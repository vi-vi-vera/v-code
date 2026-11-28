import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { sql } from 'drizzle-orm'
import request from 'supertest'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { createDb } from '../src/db/client.js'
import { TEST_DATABASE_URL } from './global-setup.js'
import { chatDeps, FakeSandbox } from './helpers.js'

const { db, pool } = createDb(TEST_DATABASE_URL)
afterAll(() => pool.end())

let sandbox: FakeSandbox
let app: ReturnType<typeof createApp>

beforeEach(async () => {
  await db.execute(sql`truncate users, projects, threads, conversations, messages, claude_session_entries, versions cascade`)
  sandbox = new FakeSandbox()
  app = createApp(chatDeps(db, sandbox))
})

const script = [
  { type: 'text-delta', id: 'b1', delta: '你' },
  { type: 'text-delta', id: 'b1', delta: '好' },
  { type: 'text-delta', id: 'b1', delta: '，' },
  { type: 'text-delta', id: 'b1', delta: '世界' },
  { type: 'finish', reason: 'stop' },
]

async function createThread() {
  const project = (await request(app).post('/api/projects').send({ name: 'demo' })).body.data.project
  const thread = (await request(app).post(`/api/projects/${project.projectId}/threads`).send({})).body.data.thread
  return { sessionId: project.projectId as string, threadId: thread.threadId as string }
}

async function getSession(sessionId: string, threadId: string) {
  return (await request(app).get(`/api/sessions/${sessionId}`).query({ threadId })).body.data
}

/** 发一个 chat 请求，收到第一段数据后就断开连接（模拟刷新页面） */
async function disconnectMidStream(ids: { sessionId: string; threadId: string }) {
  const server = app.listen(0)
  const port = (server.address() as AddressInfo).port
  await new Promise<void>((resolve) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path: '/api/agent/sandbox/chat',
        method: 'POST',
        headers: { 'content-type': 'application/json' },
      },
      (res) => {
        res.once('data', () => {
          req.destroy()
          resolve()
        })
      },
    )
    req.on('error', () => {})
    req.end(JSON.stringify({ ...ids, prompt: 'hi' }))
  })
  return async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
}

describe('刷新后接回', () => {
  it('客户端断开不会取消这一轮：后台继续跑完并落库', async () => {
    const ids = await createThread()
    sandbox.scripts = [script]
    sandbox.delayMs = 60
    const close = await disconnectMidStream(ids)
    try {
      await new Promise((r) => setTimeout(r, 1200))
      const session = await getSession(ids.sessionId, ids.threadId)
      expect(session.conversations).toHaveLength(1)
      expect(session.conversations[0].status).toBe('completed')
      expect(session.conversations[0].messages.some((m: { parts: unknown[] }) => m.parts.length > 0)).toBe(true)
    } finally {
      await close()
    }
  })

  it('断连后仍然能通过 cancel 停止这一轮', async () => {
    const ids = await createThread()
    sandbox.scripts = [script]
    sandbox.delayMs = 120
    const close = await disconnectMidStream(ids)
    try {
      const session = await getSession(ids.sessionId, ids.threadId)
      expect(session.streamStatus.hasActiveStream).toBe(true)
      const res = await request(app).post(`/api/conversations/${session.conversations[0].conversationId}/cancel`)
      expect(res.body.data.cancelled).toBe(true)
      await new Promise((r) => setTimeout(r, 800))
      const after = await getSession(ids.sessionId, ids.threadId)
      expect(after.conversations[0].status).toBe('cancelled')
      expect(after.streamStatus.hasActiveStream).toBe(false)
    } finally {
      await close()
    }
  })
})
