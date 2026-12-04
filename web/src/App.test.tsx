import { fireEvent, render, screen } from '@testing-library/react'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { describe, expect, it, vi } from 'vitest'
import { routes } from '@/routes/config'
import type { Session } from '@/services/api/types'

const ok = (data: unknown) => Response.json({ code: 0, status: 'success', data })

function session(overrides: Partial<Session> = {}): Session {
  return {
    projectId: 'p1',
    sessionId: 'p1',
    name: '演示项目',
    isPinned: false,
    pinnedAt: null,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    prompt: null,
    initialPromptState: { hasPrompt: false, autoSend: false, reason: 'missing_prompt' },
    activeThreadId: null,
    currentThread: null,
    chatThreads: [],
    conversations: [],
    streamStatus: { hasActiveStream: false },
    ...overrides,
  }
}

/** 后端 SSE：每条 data: {json}，最后 [DONE] */
function sse(chunks: unknown[]) {
  const body = chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n'
  return new Response(body, { headers: { 'content-type': 'text/event-stream', 'x-vercel-ai-ui-message-stream': 'v1' } })
}

function renderAt(path: string) {
  const router = createMemoryRouter([{ path: '/', children: routes }], { initialEntries: [path] })
  render(<RouterProvider router={router} />)
  return router
}

describe('homepage', () => {
  it('creates a project with the prompt and opens its chat page', async () => {
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.startsWith('/api/projects') && init?.method === 'POST') return ok({ project: session() })
      if (url.startsWith('/api/projects')) return ok({ projects: [], count: 0, total: 0, limit: 6, offset: 0 })
      return ok(session())
    })
    vi.stubGlobal('fetch', fetchMock)
    const router = renderAt('/')

    const input = screen.getByLabelText('输入消息')
    fireEvent.change(input, { target: { value: '做一个待办应用' } })
    fireEvent.keyDown(input, { key: 'Enter' })

    await vi.waitFor(() => expect(router.state.location.pathname).toBe('/code/p1'))
    const post = fetchMock.mock.calls.find(([, init]) => init?.method === 'POST')
    expect(JSON.parse(String(post?.[1]?.body))).toEqual({ prompt: '做一个待办应用' })
  })

  it('首页有 Git 导入入口，提交后去「全部项目」看进度', async () => {
    sessionStorage.clear()
    const inProgress = session({ importStatus: 'pending' })
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/projects/import-git' && init?.method === 'POST') {
        return ok({ project: session(), jobId: 'j1', status: 'pending' })
      }
      if (url.startsWith('/api/projects')) return ok({ projects: [inProgress], count: 1, total: 1, limit: 6, offset: 0 })
      if (url.startsWith('/api/usage/summary')) {
        return ok({ totals: { turns: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, durationMs: 0 }, byProject: [], recent: [] })
      }
      return ok(session())
    })
    vi.stubGlobal('fetch', fetchMock)
    const router = renderAt('/')

    fireEvent.click(screen.getByRole('button', { name: '从 Git 导入' }))
    fireEvent.change(await screen.findByLabelText('仓库地址'), { target: { value: 'https://github.com/a/b' } })
    fireEvent.click(screen.getByRole('button', { name: '开始导入' }))

    await vi.waitFor(() => expect(router.state.location.pathname).toBe('/projects'))
    const post = fetchMock.mock.calls.find(([url]) => url === '/api/projects/import-git')
    expect(JSON.parse(String(post?.[1]?.body))).toEqual({ url: 'https://github.com/a/b' })
    expect(sessionStorage.getItem('vcode:pending-import-project')).toBe('p1')
  })

  it('首页「最近项目」不显示还在导入中的项目', async () => {
    const inProgress = session({ projectId: 'p2', sessionId: 'p2', name: '导入中项目', importStatus: 'running' })
    const done = session({ projectId: 'p1', sessionId: 'p1', name: '已完成项目' })
    vi.stubGlobal('fetch', vi.fn(async (url: string) =>
      url.startsWith('/api/projects')
        ? ok({ projects: [inProgress, done], count: 2, total: 2, limit: 6, offset: 0 })
        : ok({})))
    renderAt('/')
    expect(await screen.findByRole('link', { name: '已完成项目' })).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: '导入中项目' })).not.toBeInTheDocument()
  })
})

describe('chat page', () => {
  it('streams a reply in a draft thread, then swaps ?threadId=new for the real id', async () => {
    const chatBodies: unknown[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (url === '/api/agent/sandbox/chat') {
          chatBodies.push(JSON.parse(String(init?.body)))
          return sse([
            { type: 'start', messageId: 'a1', messageMetadata: { conversationId: 'c1', sessionId: 'p1' } },
            { type: 'start-step' },
            { type: 'text-start', id: 'b1' },
            { type: 'text-delta', id: 'b1', delta: '你好，' },
            { type: 'text-delta', id: 'b1', delta: '我在。' },
            { type: 'text-end', id: 'b1' },
            { type: 'finish-step' },
            { type: 'finish', finishReason: 'stop', messageMetadata: { conversationId: 'c1', threadId: 't1' } },
          ])
        }
        if (url.includes('threadId=t1')) {
          const thread = { threadId: 't1', title: '你好', status: 'active' as const, lastMessageAt: null, createdAt: '' }
          return ok(
            session({
              activeThreadId: 't1',
              currentThread: thread,
              chatThreads: [thread],
              conversations: [
                {
                  conversationId: 'c1',
                  threadId: 't1',
                  status: 'completed',
                  error: null,
                  createdAt: '2026-01-01T00:00:00Z',
                  finishedAt: '2026-01-01T00:00:12Z',
                  checkpoint: null,
                  messages: [
                    { id: 'u1', messageId: 'u1', role: 'user', parts: [{ type: 'text', text: '你好' }], metadata: null, createdAt: '' },
                    { id: 'a1', messageId: 'a1', role: 'assistant', parts: [{ type: 'text', text: '你好，我在。' }], metadata: null, createdAt: '' },
                  ],
                },
              ],
            }),
          )
        }
        return ok(session())
      }),
    )
    const router = renderAt('/code/p1?threadId=new')
    expect(await screen.findByText('演示项目')).toBeInTheDocument()

    const input = screen.getByLabelText('输入消息')
    fireEvent.change(input, { target: { value: '你好' } })
    fireEvent.keyDown(input, { key: 'Enter' })

    await screen.findByText('你好，我在。')
    expect(chatBodies).toEqual([{ sessionId: 'p1', threadId: 'new', prompt: '你好' }])
    // 结束后拉取落库消息、地址栏换成真实 threadId；chatId 随之变化，消息以落库版本重新渲染
    await vi.waitFor(() => expect(router.state.location.search).toBe('?threadId=t1'))
    expect(screen.getByText('你好，我在。')).toBeInTheDocument()
    expect(screen.getByText('你好')).toBeInTheDocument()
    // 重新拉取的会话带起止时间，助手消息末尾显示本轮耗时
    expect(await screen.findByLabelText('本轮耗时')).toHaveTextContent('12s')
  })

  it('auto-sends the homepage prompt once for a brand-new project', async () => {
    const chatBodies: unknown[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (url === '/api/agent/sandbox/chat') {
          chatBodies.push(JSON.parse(String(init?.body)))
          return sse([{ type: 'start', messageId: 'a1' }, { type: 'finish', finishReason: 'error' }])
        }
        return ok(session({ prompt: '做一个待办应用', initialPromptState: { hasPrompt: true, autoSend: true, reason: 'new_empty_project' } }))
      }),
    )
    renderAt('/code/p1')
    await vi.waitFor(() => expect(chatBodies).toEqual([{ sessionId: 'p1', prompt: '做一个待办应用' }]))
    expect(await screen.findByText('做一个待办应用')).toBeInTheDocument()
  })

  it('polls while a previous run is still going after a reload, then settles', async () => {
    const thread = { threadId: 't1', title: 't', status: 'active' as const, lastMessageAt: null, createdAt: '' }
    const withAssistant = (text: string, running: boolean) =>
      session({
        activeThreadId: 't1',
        currentThread: thread,
        chatThreads: [thread],
        streamStatus: running ? { hasActiveStream: true, conversationId: 'c1', threadId: 't1' } : { hasActiveStream: false },
        conversations: [
          {
            conversationId: 'c1',
            threadId: 't1',
            status: running ? 'running' : 'completed',
            error: null,
            createdAt: '2026-01-01T00:00:00Z',
            finishedAt: running ? null : '2026-01-01T00:00:05Z',
            checkpoint: null,
            messages: [
              { id: 'u1', messageId: 'u1', role: 'user', parts: [{ type: 'text', text: '数数' }], metadata: null, createdAt: '' },
              { id: 'a1', messageId: 'a1', role: 'assistant', parts: [{ type: 'text', text }], metadata: null, createdAt: '' },
            ],
          },
        ],
      })
    let calls = 0
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ok(++calls === 1 ? withAssistant('1 2 3', true) : withAssistant('1 2 3 4 5 完', false))),
    )
    renderAt('/code/p1')

    expect(await screen.findByText('1 2 3')).toBeInTheDocument()
    expect(screen.getByLabelText('停止')).toBeInTheDocument()
    expect(await screen.findByText('1 2 3 4 5 完', {}, { timeout: 4000 })).toBeInTheDocument()
    await vi.waitFor(() => expect(screen.getByLabelText('发送')).toBeInTheDocument())
  })

  it('从新对话草稿切到历史线程时显示历史消息', async () => {
    const thread = { threadId: 't1', title: '历史对话一', status: 'active' as const, lastMessageAt: null, createdAt: '' }
    const draft = session({ chatThreads: [thread], currentThread: null, activeThreadId: null, conversations: [] })
    const history = session({
      chatThreads: [thread],
      currentThread: thread,
      activeThreadId: 't1',
      conversations: [
        {
          conversationId: 'c1',
          threadId: 't1',
          status: 'completed',
          error: null,
          createdAt: '2026-01-01T00:00:00Z',
          finishedAt: '2026-01-01T00:00:05Z',
          checkpoint: null,
          messages: [
            { id: 'u1', messageId: 'u1', role: 'user', parts: [{ type: 'text', text: '旧问题' }], metadata: null, createdAt: '' },
            { id: 'a1', messageId: 'a1', role: 'assistant', parts: [{ type: 'text', text: '历史回答' }], metadata: null, createdAt: '' },
          ],
        },
      ],
    })
    vi.stubGlobal('fetch', vi.fn(async (url: string) => (String(url).includes('threadId=t1') ? ok(history) : ok(draft))))
    const router = renderAt('/code/p1?threadId=new')
    expect(await screen.findByText('演示项目')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: /历史/ }))
    fireEvent.click(await screen.findByRole('button', { name: '历史对话一' }))
    await vi.waitFor(() => expect(router.state.location.search).toBe('?threadId=t1'))
    expect(await screen.findByText('历史回答')).toBeInTheDocument()
  })

  it('shows a friendly message when the project is busy (423)', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url === '/api/agent/sandbox/chat') {
          return Response.json({ code: 1, status: 'error', message: 'Session is locked', data: { reason: 'session_locked' } }, { status: 423 })
        }
        return ok(session())
      }),
    )
    renderAt('/code/p1')
    await screen.findByText('演示项目')
    const input = screen.getByLabelText('输入消息')
    fireEvent.change(input, { target: { value: 'hi' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(await screen.findByRole('alert')).toHaveTextContent('项目里有一轮对话正在运行')
  })
})
