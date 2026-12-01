import { createHash } from 'node:crypto'
import { and, desc, eq } from 'drizzle-orm'
import type { Db } from '../db/client.js'
import { deploymentFiles, deployments } from '../db/schema.js'
import { commandToShell, quoteArg } from '../preview/manifest.js'
import type { ExecChunk, SandboxProvider } from '../sandbox/types.js'
import { IGNORE_DIRS } from '../workspace/paths.js'
import { extractArchive, MAX_FILE_BYTES, mimeFromPath } from './archive.js'
import { readBuildPlan, type BuildPlan } from './build-plan.js'

/**
 * 静态网站发布（M4 12a）。对应源码 deploy.service.ts / storage.service.ts：
 * 简化点在产物存数据库逐文件（不引对象存储）、构建放在沙箱内（不把用户代码搬出隔离环境）、
 * 状态用轮询而不是 SSE 流、hash 按项目派生（重新部署地址不变）。
 */

const WORKDIR = '/workspace'
const BUILD_TIMEOUT_MS = 120_000

/**
 * 同一项目同时只允许一个构建。Map 的 value 在第一次同步调用时就占位，
 * 避免两个并发请求都穿过 await readBuildPlan / db.insert 各建一条记录。
 * 服务重启后靠数据库里的 building 记录自愈（见 recoverStaleDeployments）。
 */
type StartResult = { deploymentId: string; hash: string; url: string; status: 'building' }
type InFlight = { deploymentId: string | null; promise: Promise<StartResult> }
const inFlight = new Map<string, InFlight>()

export function deployHash(projectId: string) {
  return createHash('sha256').update(projectId).digest('hex').slice(0, 12)
}

/** 站点地址：同源路径，nginx / Vite 会转发到后端 */
export function deployUrl(projectId: string) {
  return `/deploy/${deployHash(projectId)}/`
}

async function collect(chunks: AsyncIterable<ExecChunk>) {
  let stdout = ''
  let stderr = ''
  let exitCode = -1
  for await (const chunk of chunks) {
    if (chunk.type === 'stdout') stdout += chunk.data
    else if (chunk.type === 'stderr') stderr += chunk.data
    else exitCode = chunk.code
  }
  return { stdout, stderr, exitCode }
}

function message(err: unknown) {
  return (err instanceof Error ? err.message : String(err)).slice(0, 500)
}

/** 静态模式：把工作区里的静态文件原样打包，跳过依赖目录与项目配置 */
function staticArchiveCommand() {
  const ignores = IGNORE_DIRS.map((dir) => `-not -path '*/${dir}/*'`).join(' ')
  return `find . -type f ${ignores} -not -name '*.log' -not -name '.vcode.json' -not -name 'package*.json' -size -${MAX_FILE_BYTES}c -print0 | tar --null -czf - -T - | base64 -w0`
}

function buildCommand(plan: Extract<BuildPlan, { mode: 'build' }>, projectId: string) {
  const steps: string[] = []
  if (plan.install?.length) steps.push(commandToShell(plan.install))
  const build = [...plan.build]
  // Vite 必须知道站点前缀，否则生成的 /assets/xxx.js 会打到平台根路径上
  if (plan.vite && !build.some((arg) => arg.includes('--base'))) {
    build.push('--', '--base', deployUrl(projectId))
  }
  steps.push(commandToShell(build))
  const archiveCmd = `find . -type f -not -path '*/node_modules/*' -size -${MAX_FILE_BYTES}c -print0 | tar --null -czf - -T - | base64 -w0`
  // 安装/构建的日志必须走 stderr：stdout 只允许出现产物的 base64，否则解包会拿到 npm 日志
  return `{ ${steps.join(' && ')} ; } 1>&2 && cd ${quoteArg(plan.outputDir)} && ${archiveCmd}`
}

function archiveCommand(plan: BuildPlan, projectId: string) {
  const command = plan.mode === 'static' ? staticArchiveCommand() : buildCommand(plan, projectId)
  return `cd ${WORKDIR} && ${command}`
}

async function runBuild(db: Db, sandbox: SandboxProvider, deploymentId: string, projectId: string, plan: BuildPlan) {
  try {
    await sandbox.ensure(projectId)
    const command = archiveCommand(plan, projectId)
    const result = await collect(sandbox.exec(projectId, command, { signal: AbortSignal.timeout(BUILD_TIMEOUT_MS) }))
    if (result.exitCode !== 0) {
      throw new Error(`构建失败（退出码 ${result.exitCode}）：${result.stderr.slice(0, 300) || '没有输出'}`)
    }
    const entries = extractArchive(result.stdout.trim())
    if (entries.length === 0) throw new Error('构建产物是空的，检查 outputDir 是否正确')

    const totalSize = entries.reduce((sum, entry) => sum + entry.data.length, 0)
    await db.transaction(async (tx) => {
      await tx.insert(deploymentFiles).values(
        entries.map((entry) => ({
          deploymentId,
          path: entry.path,
          content: entry.data.toString('base64'),
          mime: mimeFromPath(entry.path),
          size: entry.data.length,
        })),
      )
      await tx
        .update(deployments)
        .set({ status: 'success', fileCount: entries.length, totalSize, completedAt: new Date(), error: null })
        .where(eq(deployments.id, deploymentId))
    })
  } catch (err) {
    console.error('[deploy] 构建或上传产物失败', message(err))
    await db
      .update(deployments)
      .set({ status: 'failed', error: message(err), completedAt: new Date() })
      .where(eq(deployments.id, deploymentId))
      .catch(() => {})
  } finally {
    inFlight.delete(projectId)
  }
}

/** 发起一次发布：立刻返回 building 记录，构建在后台跑（前端轮询状态） */
export function startDeploy(db: Db, sandbox: SandboxProvider, projectId: string): Promise<StartResult> {
  const existing = inFlight.get(projectId)
  if (existing) {
    return existing.deploymentId
      ? Promise.resolve({ deploymentId: existing.deploymentId, hash: deployHash(projectId), url: deployUrl(projectId), status: 'building' })
      : existing.promise
  }

  const entry: InFlight = { deploymentId: null, promise: undefined as unknown as Promise<StartResult> }
  entry.promise = (async () => {
    const plan = await readBuildPlan(sandbox, projectId)
    const hash = deployHash(projectId)
    const url = deployUrl(projectId)
    const buildCommandText = plan.mode === 'build' ? commandToShell(plan.build) : null
    const outputDir = plan.mode === 'build' ? plan.outputDir : null
    const [row] = await db
      .insert(deployments)
      .values({ projectId, hash, url, status: 'building', buildCommand: buildCommandText, outputDir })
      .returning({ id: deployments.id })
    if (!row) throw new Error('创建部署记录失败')
    entry.deploymentId = row.id
    void runBuild(db, sandbox, row.id, projectId, plan)
    return { deploymentId: row.id, hash, url, status: 'building' as const }
  })()
  inFlight.set(projectId, entry)
  // 读取构建计划失败时不留下占位（后台构建正常结束时由 runBuild 的 finally 清掉）
  void entry.promise.catch(() => inFlight.delete(projectId))
  return entry.promise
}

export async function listDeployments(db: Db, projectId: string) {
  const rows = await db
    .select()
    .from(deployments)
    .where(eq(deployments.projectId, projectId))
    .orderBy(desc(deployments.createdAt))
  const active = rows.find((row) => row.status === 'success') ?? null
  return { deployments: rows, hash: deployHash(projectId), url: deployUrl(projectId), activeDeploymentId: active?.id ?? null }
}

export async function getDeploymentStatus(db: Db, projectId: string, deploymentId: string) {
  const [row] = await db
    .select()
    .from(deployments)
    .where(and(eq(deployments.id, deploymentId), eq(deployments.projectId, projectId)))
  return row ?? null
}

/** 下线：把该项目所有成功记录标 offline（历史保留、产物不删），站点随即 404 */
export async function offlineDeployment(db: Db, projectId: string, deploymentId: string) {
  const row = await getDeploymentStatus(db, projectId, deploymentId)
  if (!row) throw new Error('部署记录不存在')
  await db
    .update(deployments)
    .set({ status: 'offline' })
    .where(and(eq(deployments.projectId, projectId), eq(deployments.status, 'success')))
  return { offlined: true }
}

/** 服务重启后，进程里已不存在的 building 记录不该永远卡住 */
export async function recoverStaleDeployments(db: Db) {
  const stale = await db
    .select({ id: deployments.id })
    .from(deployments)
    .where(eq(deployments.status, 'building'))
  if (stale.length === 0) return 0
  await db
    .update(deployments)
    .set({ status: 'failed', error: '服务重启，构建未完成', completedAt: new Date() })
    .where(eq(deployments.status, 'building'))
  return stale.length
}

/** 静态站点反代：按 hash 取该项目最新的成功发布 */
export async function activeDeployment(db: Db, hash: string) {
  const [row] = await db
    .select()
    .from(deployments)
    .where(and(eq(deployments.hash, hash), eq(deployments.status, 'success')))
    .orderBy(desc(deployments.createdAt))
    .limit(1)
  return row ?? null
}

export async function findDeploymentFile(db: Db, deploymentId: string, filePath: string) {
  const [row] = await db
    .select()
    .from(deploymentFiles)
    .where(and(eq(deploymentFiles.deploymentId, deploymentId), eq(deploymentFiles.path, filePath)))
    .limit(1)
  return row ?? null
}

/** SPA fallback：找不到路径时回 index.html，再退回第一个 HTML 文件 */
export async function deploymentEntry(db: Db, deploymentId: string) {
  const index = await findDeploymentFile(db, deploymentId, 'index.html')
  if (index) return index
  const [first] = await db
    .select()
    .from(deploymentFiles)
    .where(and(eq(deploymentFiles.deploymentId, deploymentId), eq(deploymentFiles.mime, 'text/html; charset=utf-8')))
    .orderBy(deploymentFiles.path)
    .limit(1)
  return first ?? null
}
