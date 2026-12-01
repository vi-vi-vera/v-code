import { eq, sql } from 'drizzle-orm'
import request from 'supertest'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { createDb } from '../src/db/client.js'
import { conversations, messages, threads, versionFileChanges, versions } from '../src/db/schema.js'
import { createSnapshot } from '../src/version/service.js'
import type { ExecChunk, ExecOptions, SandboxProvider } from '../src/sandbox/types.js'
import { TEST_DATABASE_URL } from './global-setup.js'
import { chatDeps, FakeSandbox } from './helpers.js'
import { makeArchive } from './tar.js'

const { db, pool } = createDb(TEST_DATABASE_URL)
afterAll(() => pool.end())

/** 只按预设脚本返回打包结果，不碰 Docker */
class ArchiveSandbox implements SandboxProvider {
  outputs: string[] = []
  async ensure(projectId: string) {
    return { id: `c-${projectId}`, projectId, status: 'running' as const }
  }
  async get(projectId: string) {
    return { id: `c-${projectId}`, projectId, status: 'running' as const }
  }
  async remove() {}
  async listFiles() {
    return []
  }
  async readFile() {
    return { content: '', size: 0, truncated: false }
  }
  async writeFile() {}
  async deleteFile() {}
  async inspectAddress() {
    return null
  }
  async *exec(_projectId: string, _command: string, _options?: ExecOptions): AsyncIterable<ExecChunk> {
    const output = this.outputs.shift()
    if (output !== undefined) yield { type: 'stdout', data: output }
    yield { type: 'exit', code: 0 }
  }
}

async function seed() {
  const app = createApp(chatDeps(db, new FakeSandbox()))
  const project = (await request(app).post('/api/projects').send({ name: 'demo' })).body.data.project as { projectId: string }
  const [thread] = await db.insert(threads).values({ projectId: project.projectId }).returning()
  const [first] = await db.insert(conversations).values({ threadId: thread!.id, model: 'test', status: 'completed' }).returning()
  const [second] = await db.insert(conversations).values({ threadId: thread!.id, model: 'test', status: 'completed' }).returning()
  await db.insert(messages).values([
    { conversationId: first!.id, role: 'user', seq: 1, parts: [{ type: 'text', text: '帮我建个页面' }] },
    { conversationId: second!.id, role: 'user', seq: 1, parts: [{ type: 'text', text: '把标题改掉' }] },
  ])

  const sandbox = new ArchiveSandbox()
  sandbox.outputs = [
    makeArchive({ 'index.html': '<h1>one</h1>\n' }),
    '1\n',
    makeArchive({ 'index.html': '<h1>two</h1>\n', 'app.js': 'console.log(1)\n' }),
    '2\n',
  ]
  await createSnapshot(db, sandbox, { conversationId: first!.id, projectId: project.projectId, durationMs: 1000 })
  await createSnapshot(db, sandbox, { conversationId: second!.id, projectId: project.projectId, durationMs: 2000 })

  const rows = await db.select().from(versions).where(eq(versions.projectId, project.projectId))
  return { app, projectId: project.projectId, first: rows.find((r) => r.conversationId === first!.id)!, second: rows.find((r) => r.conversationId === second!.id)! }
}

beforeEach(async () => {
  await db.execute(sql`truncate users, projects, threads, conversations, messages, claude_session_entries, versions, version_file_changes cascade`)
})

describe('GET /api/sessions/:id/versions', () => {
  it('按时间倒序返回版本，标题取每轮用户第一句话', async () => {
    const { app, projectId, first, second } = await seed()
    const res = await request(app).get(`/api/sessions/${projectId}/versions`)
    expect(res.status).toBe(200)
    const list = res.body.data.versions
    expect(list).toHaveLength(2)
    expect(list.map((v: { versionId: string }) => v.versionId)).toContain(first.id)
    expect(list[0]).toMatchObject({ versionId: second.id, parentVersionId: first.id, status: 'ready', diffReady: true })
    expect(list.find((v: { versionId: string }) => v.versionId === first.id).title).toBe('帮我建个页面')
  })

  it('查别人的项目返回 404', async () => {
    const { app } = await seed()
    expect((await request(app).get('/api/sessions/00000000-0000-4000-8000-000000000000/versions')).status).toBe(404)
  })
})

describe('GET /api/sessions/:id/versions/diff', () => {
  it('默认与 parent 比：命中缓存只给文件清单，不带正文', async () => {
    const { app, projectId, second } = await seed()
    const res = await request(app).get(`/api/sessions/${projectId}/versions/diff`).query({ to: second.id })
    expect(res.status).toBe(200)
    expect(res.body.data).toMatchObject({ source: 'database', mode: 'index', fromVersionId: second.parentVersionId })
    expect(res.body.data.stats).toEqual({ filesChanged: 2, insertions: 2, deletions: 1 })
    expect(res.body.data.files.map((f: { filePath: string; changeType: string }) => [f.filePath, f.changeType])).toEqual([
      ['app.js', 'added'],
      ['index.html', 'modified'],
    ])
    expect(res.body.data.files.every((f: { oldContent: unknown; newContent: unknown }) => f.oldContent === null && f.newContent === null)).toBe(true)
  })

  it('带 filePath 才返回单文件的新旧正文', async () => {
    const { app, projectId, second } = await seed()
    const res = await request(app).get(`/api/sessions/${projectId}/versions/diff`).query({ to: second.id, filePath: 'index.html' })
    expect(res.body.data.mode).toBe('file')
    expect(res.body.data.files).toHaveLength(1)
    expect(res.body.data.files[0]).toMatchObject({
      oldContent: '<h1>one</h1>\n',
      newContent: '<h1>two</h1>\n',
      linesAdded: 1,
      linesDeleted: 1,
    })
  })

  it('指定任意 from 时实时解两份存档', async () => {
    const { app, projectId, first, second } = await seed()
    // 故意把缓存标记去掉，强制走 archive 路径
    await db.update(versions).set({ diffReady: false }).where(eq(versions.id, second.id))
    await db.delete(versionFileChanges).where(eq(versionFileChanges.versionId, second.id))
    const res = await request(app).get(`/api/sessions/${projectId}/versions/diff`).query({ to: second.id, from: first.id })
    expect(res.status).toBe(200)
    expect(res.body.data.source).toBe('archive')
    expect(res.body.data.stats).toEqual({ filesChanged: 2, insertions: 2, deletions: 1 })
  })

  it('首版没有 parent：所有文件都是新增', async () => {
    const { app, projectId, first } = await seed()
    const res = await request(app).get(`/api/sessions/${projectId}/versions/diff`).query({ to: first.id })
    expect(res.body.data.fromVersionId).toBeNull()
    expect(res.body.data.files.map((f: { changeType: string }) => f.changeType)).toEqual(['added'])
  })

  it('参数与状态校验', async () => {
    const { app, projectId, second } = await seed()
    expect((await request(app).get(`/api/sessions/${projectId}/versions/diff`).query({ to: 'not-a-uuid' })).status).toBe(400)
    expect((await request(app).get(`/api/sessions/${projectId}/versions/diff`).query({ to: '00000000-0000-4000-8000-000000000000' })).status).toBe(404)
    await db.update(versions).set({ status: 'failed', archive: '' }).where(eq(versions.id, second.id))
    expect((await request(app).get(`/api/sessions/${projectId}/versions/diff`).query({ to: second.id })).status).toBe(400)
  })

  it('不能拿别的项目版本来对比', async () => {
    const { app, projectId, second } = await seed()
    const other = (await request(app).post('/api/projects').send({ name: 'other' })).body.data.project as { projectId: string }
    const [thread] = await db.insert(threads).values({ projectId: other.projectId }).returning()
    const [conversation] = await db.insert(conversations).values({ threadId: thread!.id, model: 'test', status: 'completed' }).returning()
    const sandbox = new ArchiveSandbox()
    sandbox.outputs = [makeArchive({ 'x.txt': 'x\n' }), '1\n']
    await createSnapshot(db, sandbox, { conversationId: conversation!.id, projectId: other.projectId, durationMs: 100 })
    const [foreign] = await db.select().from(versions).where(eq(versions.projectId, other.projectId))

    expect((await request(app).get(`/api/sessions/${projectId}/versions/diff`).query({ to: second.id, from: foreign!.id })).status).toBe(404)
    expect((await request(app).get(`/api/sessions/${other.projectId}/versions/diff`).query({ to: second.id })).status).toBe(404)
    expect((await request(app).get(`/api/sessions/${other.projectId}/versions`)).body.data.versions).toHaveLength(1)
  })
})
