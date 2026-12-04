import { eq, sql } from 'drizzle-orm'
import request from 'supertest'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { createDb } from '../src/db/client.js'
import { projectImportJobs, projects } from '../src/db/schema.js'
import { buildCloneCommand, friendlyCloneError, recoverStaleImportJobs, validateBranch, validateRepoUrl } from '../src/git/import.js'
import type { ExecChunk, ExecOptions } from '../src/sandbox/types.js'
import { TEST_DATABASE_URL } from './global-setup.js'
import { chatDeps, FakeSandbox } from './helpers.js'

const { db, pool } = createDb(TEST_DATABASE_URL)
afterAll(() => pool.end())

const REPO = 'https://github.com/octocat/Hello-World.git'

class ImportSandbox extends FakeSandbox {
  results: { stdout?: string; stderr?: string; code: number }[] = []
  cloneCommands: string[] = []
  override async *exec(_projectId: string, command: string, _options?: ExecOptions): AsyncIterable<ExecChunk> {
    this.cloneCommands.push(command)
    const result = this.results.shift() ?? { code: 0 }
    if (result.stdout) yield { type: 'stdout', data: result.stdout }
    if (result.stderr) yield { type: 'stderr', data: result.stderr }
    yield { type: 'exit', code: result.code }
  }
}

let sandbox: ImportSandbox
let app: ReturnType<typeof createApp>

beforeEach(async () => {
  await db.execute(
    sql`truncate users, projects, threads, conversations, messages, claude_session_entries, project_import_jobs cascade`,
  )
  sandbox = new ImportSandbox()
  app = createApp(chatDeps(db, sandbox))
})

async function waitForStatus(jobId: string, status: 'running' | 'success' | 'failed') {
  for (let attempt = 0; attempt < 100; attempt++) {
    const [job] = await db.select().from(projectImportJobs).where(eq(projectImportJobs.id, jobId))
    if (job?.status === status) return job
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  throw new Error(`导入任务没有进入 ${status}`)
}

describe('导入参数校验（纯函数）', () => {
  it('只接受公开 GitHub 仓库 URL', () => {
    expect(validateRepoUrl(REPO)).toBe(REPO)
    expect(validateRepoUrl('https://github.com/octocat/Hello-World')).toContain('Hello-World')
    for (const bad of [
      'http://github.com/a/b',
      'https://gitlab.com/a/b',
      'https://github.com/a/b?x=1',
      'https://github.com/a/b;rm',
      'https://github.com/a/../b',
      'https://user@github.com/a/b',
    ]) {
      expect(() => validateRepoUrl(bad)).toThrow('只支持')
    }
  })

  it('分支名拒绝被当成参数或注入 shell', () => {
    expect(validateBranch('main')).toBe('main')
    expect(validateBranch('feature/x')).toBe('feature/x')
    for (const bad of ['-x', 'a;rm', 'a..b', 'a b', 'a$b']) {
      expect(() => validateBranch(bad)).toThrow('分支名')
    }
  })

  it('clone 命令把 URL 与分支都单引号包裹，不含裸分号', () => {
    const command = buildCloneCommand(REPO, 'main')
    expect(command).toContain("'git' 'clone' '--depth' '1' '--branch' 'main'")
    expect(command).toContain(`'${REPO}'`)
    expect(command).not.toContain(';')
    expect(buildCloneCommand(REPO)).not.toContain('--branch')
  })

  it('把 GitHub 的认证类报错翻译成可读提示，其它错误保留原因', () => {
    expect(friendlyCloneError("Cloning into '.'...\nfatal: could not read Username for 'https://github.com'", 128)).toBe(
      '仓库不存在或不是公开仓库（首版只支持公开 GitHub 仓库）',
    )
    expect(friendlyCloneError('fatal: repository not found', 128)).toContain('仓库不存在或不是公开仓库')
    expect(friendlyCloneError('fatal: network unreachable', 128)).toContain('network unreachable')
  })
})

describe('POST /api/projects/import-git', () => {
  it('立即返回 202 和 pending 任务，后台 clone 成功后列表带状态', async () => {
    sandbox.results = [{ code: 0 }]
    const res = await request(app).post('/api/projects/import-git').send({ url: REPO, branch: 'main' })
    expect(res.status).toBe(202)
    expect(res.body.data.status).toBe('pending')
    expect(res.body.data.project.name).toBe('Hello-World')
    expect(res.body.data.jobId).toBeTruthy()

    const job = await waitForStatus(res.body.data.jobId, 'success')
    expect(job.error).toBeNull()
    expect(sandbox.cloneCommands[0]).toContain(`'${REPO}'`)

    const list = await request(app).get('/api/projects')
    expect(list.body.data.projects[0]).toMatchObject({ name: 'Hello-World', importStatus: 'success', importError: null })
  })

  it('clone 失败时保留项目，任务标 failed 并带上可读原因', async () => {
    sandbox.results = [{ stderr: 'fatal: repository not found', code: 128 }]
    const res = await request(app).post('/api/projects/import-git').send({ url: REPO })
    expect(res.status).toBe(202)

    const job = await waitForStatus(res.body.data.jobId, 'failed')
    expect(job.error).toContain('仓库不存在或不是公开仓库')
    expect((await db.select().from(projects)).length).toBe(1)

    const list = await request(app).get('/api/projects')
    expect(list.body.data.projects[0]).toMatchObject({ importStatus: 'failed' })
    expect(list.body.data.projects[0].importError).toContain('仓库不存在或不是公开仓库')
  })

  it('非法 URL / 分支在开跑前就 400，且不建项目不留任务', async () => {
    const badUrl = await request(app).post('/api/projects/import-git').send({ url: 'https://evil.example/a/b' })
    expect(badUrl.status).toBe(400)
    const badBranch = await request(app).post('/api/projects/import-git').send({ url: REPO, branch: 'a;rm' })
    expect(badBranch.status).toBe(400)
    expect((await db.select().from(projects)).length).toBe(0)
    expect((await db.select().from(projectImportJobs)).length).toBe(0)
    expect(sandbox.cloneCommands).toHaveLength(0)
  })

  it('同一个项目不能同时有两条活跃任务', async () => {
    const created = (await request(app).post('/api/projects').send({ name: 'x' })).body.data.project as { projectId: string }
    await db.insert(projectImportJobs).values({ projectId: created.projectId, sourceUrl: REPO, status: 'pending' })
    await expect(
      db.insert(projectImportJobs).values({ projectId: created.projectId, sourceUrl: REPO, status: 'running' }),
    ).rejects.toThrow()
  })
})

describe('服务重启后的残留任务', () => {
  it('pending/running 标失败，已完成的不动', async () => {
    const a = (await request(app).post('/api/projects').send({ name: 'a' })).body.data.project as { projectId: string }
    const b = (await request(app).post('/api/projects').send({ name: 'b' })).body.data.project as { projectId: string }
    await db.insert(projectImportJobs).values([
      { projectId: a.projectId, sourceUrl: REPO, status: 'pending' },
      { projectId: a.projectId, sourceUrl: REPO, status: 'success' },
      { projectId: b.projectId, sourceUrl: REPO, status: 'running' },
    ])
    expect(await recoverStaleImportJobs(db)).toBe(2)
    const rows = await db.select().from(projectImportJobs)
    expect(rows.filter((row) => row.status === 'failed')).toHaveLength(2)
    expect(rows.find((row) => row.status === 'failed')?.error).toContain('服务重启')
    expect(rows.find((row) => row.status === 'success')).toBeTruthy()
  })
})
