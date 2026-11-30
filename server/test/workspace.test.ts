import { sql } from 'drizzle-orm'
import express from 'express'
import request from 'supertest'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import type { ChatService } from '../src/agent/chat.js'
import { createApp } from '../src/app.js'
import { createDb } from '../src/db/client.js'
import { conversations, threads, users } from '../src/db/schema.js'
import { createWorkspacesRouter } from '../src/routes/workspaces.js'
import { TEST_DATABASE_URL } from './global-setup.js'
import { chatDeps, FakeSandbox } from './helpers.js'

const { db, pool } = createDb(TEST_DATABASE_URL)
afterAll(() => pool.end())

beforeEach(async () => {
  await db.execute(sql`truncate users, projects, threads, conversations, messages, claude_session_entries, versions cascade`)
})

async function seed() {
  const sandbox = new FakeSandbox()
  const app = createApp(chatDeps(db, sandbox))
  const res = await request(app).post('/api/projects').send({ name: 'demo' })
  return { app, sandbox, projectId: res.body.data.project.projectId as string }
}

describe('工作区文件接口', () => {
  it('保存 → 列出 → 读取一整条链路', async () => {
    const { app, projectId } = await seed()
    const saved = await request(app)
      .post('/api/workspaces/files/sync')
      .send({ sessionId: projectId, files: { 'src/main.ts': 'hello', 'README.md': '# demo' } })
    expect(saved.status).toBe(200)
    expect(saved.body.data).toMatchObject({ syncedFiles: 2, failedFiles: 0 })

    const list = await request(app).post('/api/workspaces/files/list').send({ sessionId: projectId })
    expect(list.body.data.files).toEqual([
      { path: 'README.md', size: 6 },
      { path: 'src/main.ts', size: 5 },
    ])

    const read = await request(app).post('/api/workspaces/files/read').send({ sessionId: projectId, path: 'src/main.ts' })
    expect(read.body.data).toMatchObject({ content: 'hello', size: 5, truncated: false })
  })

  it('删除文件后列表里不再出现', async () => {
    const { app, projectId } = await seed()
    await request(app).post('/api/workspaces/files/sync').send({ sessionId: projectId, files: { 'a.txt': 'A' } })
    const deleted = await request(app)
      .post('/api/workspaces/files/sync')
      .send({ sessionId: projectId, deletedPaths: ['a.txt'] })
    expect(deleted.body.data).toMatchObject({ deletedFiles: 1, failedDeletes: 0, syncedFiles: 0 })
    const list = await request(app).post('/api/workspaces/files/list').send({ sessionId: projectId })
    expect(list.body.data.files).toEqual([])
  })

  it('拒绝路径穿越、绝对路径和 shell 元字符', async () => {
    const { app, projectId } = await seed()
    for (const path of ['../evil', '/etc/passwd', 'a/../../b', "a'; rm -rf /", 'a\nb']) {
      const read = await request(app).post('/api/workspaces/files/read').send({ sessionId: projectId, path })
      expect(read.status, path).toBe(400)
      const save = await request(app)
        .post('/api/workspaces/files/sync')
        .send({ sessionId: projectId, files: { [path]: 'x' } })
      expect(save.status, path).toBe(400)
    }
  })

  it('二进制内容和大文件都拒绝', async () => {
    const { app, projectId } = await seed()
    await request(app)
      .post('/api/workspaces/files/sync')
      .send({ sessionId: projectId, files: { 'bin.dat': 'a\u0000b' } })
    const binary = await request(app).post('/api/workspaces/files/read').send({ sessionId: projectId, path: 'bin.dat' })
    expect(binary.status).toBe(400)

    const tooBig = await request(app)
      .post('/api/workspaces/files/sync')
      .send({ sessionId: projectId, files: { 'big.txt': 'x'.repeat(1024 * 1024 + 1) } })
    expect(tooBig.status).toBe(400)
  })

  it('读不存在的文件、访问不存在的项目都返回错误', async () => {
    const { app, projectId } = await seed()
    const missing = await request(app).post('/api/workspaces/files/read').send({ sessionId: projectId, path: 'nope.txt' })
    expect(missing.status).toBe(400)
    const notFound = await request(app)
      .post('/api/workspaces/files/list')
      .send({ sessionId: '00000000-0000-4000-8000-000000000000' })
    expect(notFound.status).toBe(404)
  })

  it('AI 正在同一项目里运行时，保存返回 423', async () => {
    const { projectId } = await seed()
    const [user] = await db.select().from(users)
    const [thread] = await db.insert(threads).values({ projectId }).returning()
    await db.insert(conversations).values({ threadId: thread!.id, model: 'test', status: 'running' })

    const busyApp = express()
    busyApp.use(express.json())
    busyApp.use((req, _res, next) => {
      req.userId = user!.id
      next()
    })
    busyApp.use(
      '/api/workspaces',
      createWorkspacesRouter(db, new FakeSandbox(), {
        activeConversationIn: () => 'busy-conversation',
      } as unknown as ChatService),
    )
    const saved = await request(busyApp)
      .post('/api/workspaces/files/sync')
      .send({ sessionId: projectId, files: { 'a.txt': 'A' } })
    expect(saved.status).toBe(423)
  })
})
