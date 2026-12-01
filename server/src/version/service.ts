import { randomUUID } from 'node:crypto'
import { and, desc, eq, ne } from 'drizzle-orm'
import type { Db } from '../db/client.js'
import { versionFileChanges, versions } from '../db/schema.js'
import type { SandboxProvider } from '../sandbox/types.js'
import { IGNORE_DIRS } from '../workspace/paths.js'
import { compareArchives } from './diff.js'

/**
 * 文件存档（对应源码 sandbox-file-sync.service.ts 的 captureSandboxSnapshot / syncCOSToSandbox）。
 *
 * 简化点：源码把 tar.gz 传对象存储、按文件列表上传；v-code 用沙箱里一条 find|tar|base64
 * 命令把归档取回来，直接存数据库。过滤清单、单文件上限、超时都照源码。
 */

const WORKDIR = '/workspace'
const MAX_FILE_SIZE = '10M'
const MAX_ARCHIVE_BYTES = 20 * 1024 * 1024
const TIMEOUT_SECONDS = 10

function findFiles() {
  const ignores = IGNORE_DIRS.map((dir) => `-not -path '*/${dir}/*'`).join(' ')
  return `find . -type f ${ignores} -not -name '*.log' -size -${MAX_FILE_SIZE}`
}

async function runCommand(sandbox: SandboxProvider, projectId: string, command: string, stdin?: string) {
  let stdout = ''
  let stderr = ''
  let exitCode = -1
  for await (const chunk of sandbox.exec(projectId, command, stdin === undefined ? {} : { stdin })) {
    if (chunk.type === 'stdout') stdout += chunk.data
    else if (chunk.type === 'stderr') stderr += chunk.data
    else exitCode = chunk.code
  }
  return { stdout, stderr, exitCode }
}

function message(err: unknown) {
  return err instanceof Error ? err.message : String(err)
}

/**
 * 存档成功后算相对上一条 ready 存档的差异并落库。
 * 差异只用于展示，算失败不能把一份好存档标成 failed，所以自己吞掉异常。
 */
async function recordChanges(db: Db, versionId: string, parentArchive: string | null, archive: string) {
  try {
    const { changes } = compareArchives(parentArchive, archive)
    await db.transaction(async (tx) => {
      // 同一轮重拍存档时，先清掉旧清单
      await tx.delete(versionFileChanges).where(eq(versionFileChanges.versionId, versionId))
      if (changes.length > 0) {
        await tx.insert(versionFileChanges).values(
          changes.map((change) => ({
            versionId,
            path: change.path,
            changeType: change.changeType,
            oldContent: change.oldContent,
            newContent: change.newContent,
            linesAdded: change.linesAdded,
            linesDeleted: change.linesDeleted,
            isBinary: change.isBinary,
            tooLarge: change.tooLarge,
          })),
        )
      }
      await tx.update(versions).set({ diffReady: true }).where(eq(versions.id, versionId))
    })
  } catch (err) {
    console.error('[version] 计算版本差异失败，存档仍可用', message(err))
  }
}

/** 一轮正常结束后给沙箱文件拍张照片。失败只记一条 failed，不影响对话已经完成 */
export async function createSnapshot(
  db: Db,
  sandbox: SandboxProvider,
  params: { conversationId: string; projectId: string; durationMs: number },
): Promise<void> {
  const base = { conversationId: params.conversationId, projectId: params.projectId, durationMs: params.durationMs }
  try {
    await sandbox.ensure(params.projectId)
    const captured = await runCommand(
      sandbox,
      params.projectId,
      `cd ${WORKDIR} && ${findFiles()} -print0 | timeout ${TIMEOUT_SECONDS}s tar --null -czf - -T - | base64 -w0`,
    )
    if (captured.exitCode !== 0) throw new Error(`打包失败（退出码 ${captured.exitCode}）：${captured.stderr.slice(0, 200)}`)
    const archive = captured.stdout.trim()
    if (!archive) throw new Error('沙箱里没有可存档的文件')
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(archive)) throw new Error('打包输出不是合法的 base64')
    const bytes = Buffer.from(archive, 'base64')
    // gzip 魔数，防止把其他命令的输出误当存档写进数据库
    if (bytes.length < 2 || bytes[0] !== 0x1f || bytes[1] !== 0x8b) throw new Error('打包输出不是 gzip 归档')
    if (bytes.length > MAX_ARCHIVE_BYTES) throw new Error('文件总大小超过 20MB，跳过存档')

    const counted = await runCommand(sandbox, params.projectId, `cd ${WORKDIR} && ${findFiles()} | wc -l`)
    const filesCount = Number.parseInt(counted.stdout.trim(), 10) || 0

    // 默认 diff 的左边是同一项目里上一条成功的存档；排除自己，重拍时不会把自己当 parent
    const [parent] = await db
      .select({ id: versions.id, archive: versions.archive })
      .from(versions)
      .where(
        and(
          eq(versions.projectId, params.projectId),
          eq(versions.status, 'ready'),
          ne(versions.conversationId, params.conversationId),
        ),
      )
      .orderBy(desc(versions.createdAt))
      .limit(1)

    const values = {
      ...base,
      archive,
      filesCount,
      totalSize: bytes.length,
      status: 'ready' as const,
      failureReason: null,
      parentVersionId: parent?.id ?? null,
      diffReady: false,
    }
    const [row] = await db
      .insert(versions)
      .values(values)
      .onConflictDoUpdate({
        target: versions.conversationId,
        // id 不变，只刷新内容与统计；差异在下面重新算
        set: {
          archive,
          filesCount,
          totalSize: bytes.length,
          status: 'ready',
          failureReason: null,
          durationMs: params.durationMs,
          parentVersionId: parent?.id ?? null,
          diffReady: false,
        },
      })
      .returning({ id: versions.id })
    if (!row) throw new Error('写入存档后没有拿到版本 id')

    await recordChanges(db, row.id, parent?.archive ?? null, archive)
  } catch (err) {
    // 存档失败（包括会话已被删除、连失败记录都写不进去）不能影响已经跑完的这一轮
    try {
      await db
        .insert(versions)
        .values({ ...base, status: 'failed', failureReason: message(err).slice(0, 500) })
        .onConflictDoUpdate({
          target: versions.conversationId,
          set: {
            status: 'failed',
            failureReason: message(err).slice(0, 500),
            archive: '',
            durationMs: params.durationMs,
            diffReady: false,
          },
        })
    } catch (writeErr) {
      console.error('[version] 记录存档失败时出错', writeErr)
    }
  }
}

/** 把某一轮的存档写回沙箱：先解压到临时目录校验，再覆盖写，不清空工作目录（与源码一致） */
export async function restoreSnapshot(
  db: Db,
  sandbox: SandboxProvider,
  params: { projectId: string; versionId: string },
): Promise<{ restoredFiles: number }> {
  const [row] = await db
    .select()
    .from(versions)
    .where(eq(versions.id, params.versionId))
  if (!row || row.projectId !== params.projectId) throw new Error('存档不存在')
  if (row.status !== 'ready' || !row.archive) throw new Error('这轮没有可用的存档')

  await sandbox.ensure(params.projectId)
  const tempDir = `/tmp/vcode-restore-${randomUUID()}`
  const result = await runCommand(
    sandbox,
    params.projectId,
    `mkdir -p ${tempDir} && base64 -d | tar -xzf - -C ${tempDir} && cp -a ${tempDir}/. ${WORKDIR}/ && rm -rf ${tempDir}`,
    row.archive,
  )
  if (result.exitCode !== 0) throw new Error(`恢复失败（退出码 ${result.exitCode}）：${result.stderr.slice(0, 200)}`)
  return { restoredFiles: row.filesCount }
}
