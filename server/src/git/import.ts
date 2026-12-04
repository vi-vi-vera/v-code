import { eq, inArray } from 'drizzle-orm'
import type { Db } from '../db/client.js'
import { projectImportJobs } from '../db/schema.js'
import { HttpError } from '../http.js'
import { quoteArg } from '../preview/manifest.js'
import { WORKDIR } from '../sandbox/docker.js'
import type { ExecChunk, SandboxProvider } from '../sandbox/types.js'

/**
 * 第 15 步（方案 B）：Git 导入。
 * 项目先建成并插一条 pending 任务，clone 在后台跑；失败保留项目、把原因写进任务，前端轮询可见。
 * 首版只支持公开 GitHub 仓库，零凭证：URL 里不带 token，也不写进 .git/config。
 */

const GITHUB_REPO_URL = /^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+(?:\.git)?$/
const SAFE_BRANCH = /^[A-Za-z0-9_./-]+$/
export const IMPORT_TIMEOUT_MS = 120_000

/** 只允许公开 GitHub 仓库；不接受 http、user@、端口、query、shell 元字符与 .. */
export function validateRepoUrl(url: string): string {
  if (!GITHUB_REPO_URL.test(url) || url.includes('..')) {
    throw new HttpError(400, '只支持 https://github.com/用户名/仓库 格式的公开仓库')
  }
  return url
}

/** 分支可选；禁止 - 开头（会被 git 当成参数）、.. 与 shell 元字符 */
export function validateBranch(branch?: string): string | undefined {
  if (branch === undefined || branch === '') return undefined
  if (!SAFE_BRANCH.test(branch) || branch.startsWith('-') || branch.includes('..')) {
    throw new HttpError(400, '分支名只能包含字母数字、_ . / -，且不能以 - 开头')
  }
  return branch
}

export function repoNameFrom(url: string): string {
  return url.split('/').pop()!.replace(/\.git$/, '')
}

/** GitHub 对「不存在 / 私有」的仓库会回 could not read Username，别让用户误以为要填凭证 */
export function friendlyCloneError(output: string, exitCode: number): string {
  const detail = output
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('Cloning into'))
    .join(' ')
    .slice(0, 300)
  if (/could not read Username|Authentication failed|repository .*not found|Repository not found/i.test(detail)) {
    return '仓库不存在或不是公开仓库（首版只支持公开 GitHub 仓库）'
  }
  return detail ? `clone 失败（退出码 ${exitCode}）：${detail}` : `clone 失败（退出码 ${exitCode}）`
}

/** 所有参数都单引号包裹，URL/分支已先经过白名单校验 */
export function buildCloneCommand(url: string, branch?: string): string {
  const args = ['git', 'clone', '--depth', '1']
  if (branch) args.push('--branch', branch)
  args.push(url, '.')
  return args.map(quoteArg).join(' ')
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

const message = (err: unknown) => (err instanceof Error ? err.message : String(err))

/** 进程内去重：同一个项目同时只跑一个导入（数据库还有唯一活跃索引兜底） */
const inFlight = new Set<string>()

export type ImportParams = {
  jobId: string
  projectId: string
  sourceUrl: string
  branch: string | null
}

/** 返回 Promise 便于单测直接 await；路由里不 await，立即返回 202 */
export async function startImportJob(
  { db, sandbox }: { db: Db; sandbox: SandboxProvider },
  params: ImportParams,
): Promise<void> {
  if (inFlight.has(params.projectId)) return
  inFlight.add(params.projectId)
  const finish = (status: 'success' | 'failed', error: string | null) =>
    db
      .update(projectImportJobs)
      .set({ status, error, completedAt: new Date() })
      .where(eq(projectImportJobs.id, params.jobId))

  try {
    await db
      .update(projectImportJobs)
      .set({ status: 'running', startedAt: new Date() })
      .where(eq(projectImportJobs.id, params.jobId))
    await sandbox.ensure(params.projectId)
    const result = await collect(
      sandbox.exec(params.projectId, buildCloneCommand(params.sourceUrl, params.branch ?? undefined), {
        cwd: WORKDIR,
        signal: AbortSignal.timeout(IMPORT_TIMEOUT_MS),
      }),
    )
    if (result.exitCode !== 0) {
      throw new Error(friendlyCloneError(result.stderr || result.stdout, result.exitCode))
    }
    await finish('success', null)
  } catch (err) {
    // 不回显完整命令；错误只留可读原因，项目本身保留
    await finish('failed', message(err).slice(0, 500)).catch(() => {})
  } finally {
    inFlight.delete(params.projectId)
  }
}

/** 服务重启后：上次没跑完的 pending/running 标失败，避免前端永远轮询 */
export async function recoverStaleImportJobs(db: Db): Promise<number> {
  const active = inArray(projectImportJobs.status, ['pending', 'running'])
  const stale = await db.select({ id: projectImportJobs.id }).from(projectImportJobs).where(active)
  if (stale.length === 0) return 0
  await db
    .update(projectImportJobs)
    .set({ status: 'failed', error: '服务重启，导入未完成', completedAt: new Date() })
    .where(active)
  return stale.length
}
