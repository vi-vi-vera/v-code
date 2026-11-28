import { eq, sql } from 'drizzle-orm'
import request from 'supertest'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { createDb } from '../src/db/client.js'
import { claudeSessionEntries, conversations, messages, threads } from '../src/db/schema.js'
import { TEST_DATABASE_URL } from './global-setup.js'
import { chatDeps, FakeSandbox } from './helpers.js'

const { db, pool } = createDb(TEST_DATABASE_URL)
afterAll(() => pool.end())

let sandbox: FakeSandbox
let app: ReturnType<typeof createApp>
beforeEach(async () => {
  await db.execute(sql`truncate users, projects, threads, conversations, messages, claude_session_entries cascade`)
  sandbox = new FakeSandbox()
  app = createApp(chatDeps(db, sandbox))
})

async function createThread() {
  const project = (await request(app).post('/api/projects').send({ name: 'demo' })).body.data.project
  const thread = (await request(app).post(`/api/projects/${project.projectId}/threads`).send({})).body.data.thread
  return { sessionId: project.projectId as string, threadId: thread.threadId as string }
}

function chat(ids: { sessionId: string; threadId: string }, prompt: string) {
  return request(app).post('/api/agent/sandbox/chat').send({ ...ids, prompt })
}

/** 解析 SSE 响应体：每条 data: 一个 JSON，最后是 [DONE] */
function parseSse(body: string) {
  const items = body
    .split('\n\n')
    .filter((s) => s.startsWith('data: '))
    .map((s) => s.slice('data: '.length))
  return { done: items.at(-1) === '[DONE]', chunks: items.filter((s) => s !== '[DONE]').map((s) => JSON.parse(s)) }
}

async function getSession(sessionId: string, threadId?: string) {
  const res = await request(app).get(`/api/sessions/${sessionId}`).query(threadId ? { threadId } : {})
  return res.body.data
}

/** 模拟 SDK 在运行中把会话记录写回后端（真实场景由 runner 的 HttpClaudeSessionStore 完成） */
async function seedTranscript(sessionId: string, threadId: string) {
  await db.insert(claudeSessionEntries).values({
    projectId: sessionId,
    threadId,
    claudeProjectKey: '-workspace',
    claudeSessionId: 's1',
    entryUuid: 'u1',
    entry: { type: 'user', uuid: 'u1' },
  })
}

const successScript = [
  { type: 'session', sessionId: 's1' },
  { type: 'text-delta', id: 'b1', delta: '你' },
  { type: 'text-delta', id: 'b1', delta: '好' },
  { type: 'tool-call', toolCallId: 't1', toolName: 'Bash', input: { command: 'ls' } },
  { type: 'tool-result', toolCallId: 't1', output: 'a.txt', isError: false },
  { type: 'usage', inputTokens: 100, outputTokens: 20, cacheReadTokens: 5 },
  { type: 'finish', reason: 'stop' },
]

describe('projects and sessions', () => {
  it('wraps responses as {code, status, data} and lists projects with pagination', async () => {
    const { sessionId, threadId } = await createThread()
    const list = await request(app).get('/api/projects').query({ limit: 10 })
    expect(list.body).toMatchObject({ code: 0, status: 'success', data: { total: 1, count: 1, limit: 10, offset: 0 } })
    expect(list.body.data.projects[0]).toMatchObject({ projectId: sessionId, sessionId, name: 'demo', isPinned: false })

    const detail = await getSession(sessionId)
    expect(detail.activeThreadId).toBe(threadId)
    expect(detail.chatThreads).toHaveLength(1)
    expect(detail.conversations).toEqual([])
    expect(detail.streamStatus).toEqual({ hasActiveStream: false })
  })

  it('renames and pins a project; pinned projects come first', async () => {
    const a = (await request(app).post('/api/projects').send({ name: 'a' })).body.data.project
    await request(app).post('/api/projects').send({ name: 'b' })
    const patched = await request(app).patch(`/api/projects/${a.projectId}`).send({ name: 'A', pinned: true })
    expect(patched.body.data).toMatchObject({ name: 'A', isPinned: true })
    const names = (await request(app).get('/api/projects')).body.data.projects.map((p: { name: string }) => p.name)
    expect(names).toEqual(['A', 'b'])
    expect((await request(app).patch(`/api/projects/${a.projectId}`).send({})).status).toBe(400)
  })

  it('returns an empty draft for threadId=new', async () => {
    const { sessionId } = await createThread()
    const detail = await getSession(sessionId, 'new')
    expect(detail.currentThread).toBeNull()
    expect(detail.conversations).toEqual([])
  })

  it('stores the homepage prompt and auto-sends it only for a brand-new project', async () => {
    const project = (await request(app).post('/api/projects').send({ prompt: '  做一个待办应用  ' })).body.data.project
    const fresh = await getSession(project.projectId)
    expect(fresh).toMatchObject({ name: '做一个待办应用', prompt: '做一个待办应用' })
    expect(fresh.initialPromptState).toEqual({ hasPrompt: true, autoSend: true, reason: 'new_empty_project' })

    // 建出线程之后（无论是否已有对话）都不再自动发送
    await request(app).post(`/api/projects/${project.projectId}/threads`).send({})
    expect((await getSession(project.projectId)).initialPromptState).toMatchObject({ autoSend: false, reason: 'active_thread' })
    expect((await getSession(project.projectId, 'new')).initialPromptState).toMatchObject({ autoSend: false, reason: 'draft_existing_project' })

    const noPrompt = (await request(app).post('/api/projects').send({ name: 'x' })).body.data.project
    expect((await getSession(noPrompt.projectId)).initialPromptState).toMatchObject({ autoSend: false, reason: 'missing_prompt' })
  })

  it('validates input and hides unknown ids behind 404 with the error envelope', async () => {
    const bad = await request(app).post('/api/projects').send({ name: '  ' })
    expect(bad.status).toBe(400)
    expect(bad.body).toMatchObject({ code: 1, status: 'error' })

    const badJson = await request(app).post('/api/projects').set('content-type', 'application/json').send('{oops')
    expect(badJson.status).toBe(400)

    expect((await request(app).get('/api/sessions/not-a-uuid')).status).toBe(404)
    expect((await request(app).get('/api/sessions/00000000-0000-0000-0000-000000000000')).status).toBe(404)
    expect((await request(app).get('/api/nothing')).body).toMatchObject({ code: 1, status: 'error' })
  })

  it('deleting a session removes its sandbox and data', async () => {
    const { sessionId } = await createThread()
    const res = await request(app).delete(`/api/sessions/${sessionId}`)
    expect(res.body).toMatchObject({ code: 0, message: 'Session deleted successfully' })
    expect(sandbox.removed).toEqual([sessionId])
    expect((await request(app).get(`/api/sessions/${sessionId}`)).status).toBe(404)
  })
})

describe('POST /api/agent/sandbox/chat', () => {
  it('streams UI chunks with tool-{name} parts and persists the conversation', async () => {
    const ids = await createThread()
    sandbox.scripts.push(successScript)

    const res = await chat(ids, '列出文件')
    expect(res.status).toBe(200)
    expect(res.headers['content-type']).toContain('text/event-stream')
    expect(res.headers['x-vercel-ai-ui-message-stream']).toBe('v1')
    expect(res.headers['x-trace-id']).toMatch(/^[0-9a-f-]{36}$/)

    const { done, chunks } = parseSse(res.text)
    expect(done).toBe(true)
    expect(chunks[0]).toMatchObject({ type: 'start', messageMetadata: { sessionId: ids.sessionId } })
    expect(chunks.at(-1)).toMatchObject({ type: 'finish', finishReason: 'stop', messageMetadata: { threadId: ids.threadId } })
    expect(chunks).toContainEqual({ type: 'tool-output-available', toolCallId: 't1', output: 'a.txt' })

    const detail = await getSession(ids.sessionId, ids.threadId)
    expect(detail.conversations).toHaveLength(1)
    const conv = detail.conversations[0]
    expect(conv).toMatchObject({ status: 'completed', inputTokens: 100, outputTokens: 20, cacheReadTokens: 5, agentSessionId: 's1' })
    expect(conv.messages.map((m: { role: string }) => m.role)).toEqual(['user', 'assistant'])
    expect(conv.messages[0].parts).toEqual([{ type: 'text', text: '列出文件' }])
    expect(conv.messages[1].messageId).toBe(chunks[0].messageId)
    expect(conv.messages[1].metadata).toMatchObject({ conversationId: conv.conversationId, model: 'test-model' })
    expect(conv.messages[1].parts).toEqual([
      { type: 'text', text: '你好', id: 'b1' },
      { type: 'tool-Bash', toolCallId: 't1', toolName: 'Bash', state: 'output-available', input: { command: 'ls' }, output: 'a.txt' },
    ])

    // 续接指针更新为本轮的 sessionId
    const thread = await db.query.threads.findFirst({ where: eq(threads.id, ids.threadId) })
    expect(thread?.providerThreadId).toBe('s1')
    expect(thread?.currentConversationId).toBe(conv.conversationId)
  })

  it('writes the assistant message while the run is still going', async () => {
    const ids = await createThread()
    // 写入是“停顿 200ms 后批量写”（与源码一致），事件间隔大于 200ms 时运行中就会落库
    sandbox.delayMs = 300
    sandbox.scripts.push([
      { type: 'text-delta', id: 'b1', delta: '第一段' },
      { type: 'text-delta', id: 'b1', delta: '……' },
      { type: 'text-delta', id: 'b1', delta: '……' },
      { type: 'text-delta', id: 'b1', delta: '……' },
      { type: 'finish', reason: 'stop' },
    ])
    const pending = chat(ids, 'hi').then((r) => r)

    // 运行期间（约 1.5s）去查库：助手消息已经存在，且已有部分内容
    let partial: unknown[] = []
    for (let i = 0; i < 20 && partial.length === 0; i++) {
      await new Promise((r) => setTimeout(r, 100))
      const [row] = await db.select({ parts: messages.parts }).from(messages).where(eq(messages.role, 'assistant'))
      partial = (row?.parts as unknown[]) ?? []
    }
    expect(partial[0]).toMatchObject({ type: 'text', id: 'b1' })
    const conv = await db.query.conversations.findFirst({ where: eq(conversations.threadId, ids.threadId) })
    expect(conv?.status).toBe('running')

    await pending
    const final = (await getSession(ids.sessionId)).conversations[0].messages[1].parts
    expect(final).toEqual([{ type: 'text', text: '第一段………………', id: 'b1' }])
  })

  it('hands the runner a session store endpoint and a token scoped to this thread', async () => {
    const ids = await createThread()
    await chat(ids, 'hi')
    const input = sandbox.input(0)
    expect(input.sessionStore.endpoint).toBe('http://host.docker.internal:4000/api/agent/sandbox/claude-session-store')
    const claims = chatDeps(db, sandbox).tokens.verify(input.sessionStore.token)
    expect(claims).toMatchObject({ projectId: ids.sessionId, threadId: ids.threadId })
  })

  describe('context resolution (resume / continue / history)', () => {
    it('first turn starts fresh', async () => {
      const ids = await createThread()
      await chat(ids, '第一句')
      const input = sandbox.input(0)
      expect(input.prompt).toBe('第一句')
      expect(input.resumeSessionId).toBeUndefined()
      expect(input.continueSession).toBeUndefined()
    })

    it('resumes by session id when the transcript exists', async () => {
      const ids = await createThread()
      sandbox.scripts.push(successScript)
      await chat(ids, '第一句')
      await seedTranscript(ids.sessionId, ids.threadId)
      await chat(ids, '第二句')
      expect(sandbox.input(1)).toMatchObject({ prompt: '第二句', resumeSessionId: 's1' })
    })

    it('continues the latest session when there is a transcript but no pointer', async () => {
      const ids = await createThread()
      await seedTranscript(ids.sessionId, ids.threadId)
      await chat(ids, 'hi')
      expect(sandbox.input(0)).toMatchObject({ continueSession: true })
      expect(sandbox.input(0).resumeSessionId).toBeUndefined()
    })

    it('falls back to history in the prompt when the transcript is missing, and clears the stale pointer', async () => {
      const ids = await createThread()
      sandbox.scripts.push(successScript)
      await chat(ids, '第一句')
      // 没有会话记录（例如被清理过），但线程里有已完成的对话
      await chat(ids, '第二句')
      const input = sandbox.input(1)
      expect(input.resumeSessionId).toBeUndefined()
      expect(input.prompt).toContain('<conversation_history>')
      expect(input.prompt).toContain('[USER]\n第一句')
      expect(input.prompt).toContain('[Tool Call] Bash({"command":"ls"})')
      expect(input.prompt).toContain('<current_user_request>\n第二句')
    })

    it('retries once with history when resume fails before any output', async () => {
      const ids = await createThread()
      sandbox.scripts.push(successScript)
      await chat(ids, '第一句')
      await seedTranscript(ids.sessionId, ids.threadId)
      sandbox.scripts.push(
        [
          { type: 'error', message: 'No conversation found with session ID: s1' },
          { type: 'finish', reason: 'error' },
        ],
        [
          { type: 'session', sessionId: 's2' },
          { type: 'text-delta', id: 'b1', delta: '接上了' },
          { type: 'finish', reason: 'stop' },
        ],
      )

      const { chunks } = parseSse((await chat(ids, '第二句')).text)
      expect(chunks.some((c) => c.type === 'error')).toBe(false)
      expect(chunks.at(-1)).toMatchObject({ type: 'finish', finishReason: 'stop' })
      expect(sandbox.input(1).resumeSessionId).toBe('s1')
      expect(sandbox.input(2).resumeSessionId).toBeUndefined()
      expect(sandbox.input(2).prompt).toContain('<conversation_history>')

      const thread = await db.query.threads.findFirst({ where: eq(threads.id, ids.threadId) })
      expect(thread?.providerThreadId).toBe('s2')
    })

    it('does not retry errors unrelated to the session', async () => {
      const ids = await createThread()
      await seedTranscript(ids.sessionId, ids.threadId)
      sandbox.scripts.push([
        { type: 'error', message: '网关超时' },
        { type: 'finish', reason: 'error' },
      ])
      const { chunks } = parseSse((await chat(ids, 'hi')).text)
      expect(chunks).toContainEqual({ type: 'error', errorText: '网关超时' })
      expect(sandbox.execCalls).toHaveLength(1)
    })
  })

  it('marks the conversation failed and keeps partial output when the agent errors', async () => {
    const ids = await createThread()
    sandbox.scripts.push([
      { type: 'text-delta', id: 'b1', delta: '写到一半' },
      { type: 'error', message: '网关超时' },
      { type: 'finish', reason: 'error' },
    ])
    const { chunks } = parseSse((await chat(ids, 'hi')).text)
    expect(chunks.at(-1)).toMatchObject({ type: 'finish', finishReason: 'error' })
    const conv = (await getSession(ids.sessionId)).conversations[0]
    expect(conv).toMatchObject({ status: 'failed', error: '网关超时' })
    expect(conv.messages[1].parts).toEqual([{ type: 'text', text: '写到一半', id: 'b1' }])
  })

  it('reports sandbox failures through the stream and keeps only the user message', async () => {
    const ids = await createThread()
    sandbox.ensureError = new Error('docker is down')
    const { chunks } = parseSse((await chat(ids, 'hi')).text)
    expect(chunks).toContainEqual({ type: 'error', errorText: 'docker is down' })
    const conv = (await getSession(ids.sessionId)).conversations[0]
    expect(conv.status).toBe('failed')
    expect(conv.messages.map((m: { role: string }) => m.role)).toEqual(['user'])
  })

  it('locks the whole project with 423 while a conversation is running, across threads', async () => {
    const ids = await createThread()
    const other = (await request(app).post(`/api/projects/${ids.sessionId}/threads`).send({})).body.data.thread.threadId
    sandbox.delayMs = 100
    sandbox.scripts.push(successScript)

    const first = chat(ids, '一').then((r) => r)
    await new Promise((r) => setTimeout(r, 150))
    const second = await chat({ sessionId: ids.sessionId, threadId: other }, '二')
    expect(second.status).toBe(423)
    expect(second.body).toMatchObject({ code: 1, status: 'error', data: { reason: 'session_locked', recoverable: true } })

    expect((await first).status).toBe(200)
    sandbox.delayMs = 0
    expect((await chat({ sessionId: ids.sessionId, threadId: other }, '三')).status).toBe(200)
  })

  it('treats running rows left by a previous server process as stale', async () => {
    const ids = await createThread()
    const [conv] = await db.insert(conversations).values({ threadId: ids.threadId, model: 'm' }).returning()
    expect((await chat(ids, 'hi')).status).toBe(200)
    const stale = await db.query.conversations.findFirst({ where: eq(conversations.id, conv!.id) })
    expect(stale).toMatchObject({ status: 'failed', error: 'interrupted: server restarted' })
  })

  it('does not cancel the run when the client disconnects', async () => {
    const ids = await createThread()
    sandbox.delayMs = 200
    sandbox.scripts.push(successScript)

    const pending = chat(ids, 'hi')
    setTimeout(() => pending.abort(), 300)
    await pending.catch(() => undefined)

    let status
    for (let i = 0; i < 30; i++) {
      status = (await db.query.conversations.findFirst({ where: eq(conversations.threadId, ids.threadId) }))?.status
      if (status !== 'running') break
      await new Promise((r) => setTimeout(r, 100))
    }
    // 刷新页面只是少了订阅者：后台继续跑完，只有 cancel 接口会 abort 这一轮
    expect(status).toBe('completed')
    expect(sandbox.execCalls[0]!.options!.signal!.aborted).toBe(false)
  })

  it('cancels via POST /api/conversations/:id/cancel', async () => {
    const ids = await createThread()
    sandbox.delayMs = 200
    sandbox.scripts.push(successScript)
    const pending = chat(ids, 'hi').then((r) => r)
    await new Promise((r) => setTimeout(r, 250))
    const conv = await db.query.conversations.findFirst({ where: eq(conversations.threadId, ids.threadId) })

    const res = await request(app).post(`/api/conversations/${conv!.id}/cancel`)
    expect(res.body).toMatchObject({ code: 0, data: { cancelled: true, conversationId: conv!.id } })
    await pending
    expect((await db.query.conversations.findFirst({ where: eq(conversations.id, conv!.id) }))?.status).toBe('cancelled')

    const again = await request(app).post(`/api/conversations/${conv!.id}/cancel`)
    expect(again.body.data).toMatchObject({ cancelled: false, status: 'cancelled' })
  })

  it('validates the request body and ids', async () => {
    const ids = await createThread()
    expect((await chat(ids, '')).status).toBe(400)
    expect((await request(app).post('/api/agent/sandbox/chat').send({ prompt: 'x' })).status).toBe(400)
    expect((await chat({ sessionId: ids.sessionId, threadId: 'draft' }, 'x')).status).toBe(400)
    expect((await chat({ sessionId: ids.sessionId, threadId: '00000000-0000-0000-0000-000000000000' }, 'x')).status).toBe(404)
  })

  describe('thread resolution (same rules as the source resolveForWrite)', () => {
    async function createProject() {
      return (await request(app).post('/api/projects').send({ name: 'demo' })).body.data.project.projectId as string
    }
    const threadCount = async () => (await db.select().from(threads)).length

    it("threadId 'new' creates a thread titled by the prompt and reports its id in the finish metadata", async () => {
      const { sessionId, threadId: existing } = await createThread()
      const { chunks } = parseSse((await chat({ sessionId, threadId: 'new' }, '帮我写一个计数器')).text)
      const created = chunks.at(-1).messageMetadata.threadId
      expect(created).toMatch(/^[0-9a-f-]{36}$/)
      expect(created).not.toBe(existing)
      const thread = await db.query.threads.findFirst({ where: eq(threads.id, created) })
      expect(thread?.title).toBe('帮我写一个计数器')
      expect((await getSession(sessionId)).activeThreadId).toBe(created)
    })

    it('no threadId creates the first thread, then keeps using the latest one', async () => {
      const sessionId = await createProject()
      const first = parseSse((await request(app).post('/api/agent/sandbox/chat').send({ sessionId, prompt: '一' })).text)
      const second = parseSse((await request(app).post('/api/agent/sandbox/chat').send({ sessionId, prompt: '二' })).text)
      expect(first.chunks.at(-1).messageMetadata.threadId).toBe(second.chunks.at(-1).messageMetadata.threadId)
      expect(await threadCount()).toBe(1)
    })

    it('does not create a thread when the project is busy', async () => {
      const ids = await createThread()
      sandbox.delayMs = 100
      sandbox.scripts.push(successScript)
      const first = chat(ids, '一').then((r) => r)
      await new Promise((r) => setTimeout(r, 150))
      expect((await chat({ sessionId: ids.sessionId, threadId: 'new' }, '二')).status).toBe(423)
      await first
      expect(await threadCount()).toBe(1)
    })
  })
})
