import { existsSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { createServer, type Server } from 'node:http'
import { eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { createDb } from '../src/db/client.js'
import { claudeSessionEntries } from '../src/db/schema.js'
import { DockerSandboxProvider } from '../src/sandbox/docker.js'
import { createSessionStoreRepository } from '../src/session-store/repository.js'
import { createSessionStoreTokens } from '../src/session-store/token.js'
import { TEST_DATABASE_URL } from './global-setup.js'
import { TEST_TOKEN_SECRET } from './helpers.js'

/**
 * 真实调用模型的端到端测试：会产生费用，默认跳过。
 * 运行方式：RUN_LLM_TESTS=1 ./node_modules/.bin/vitest run test/agent.e2e.test.ts
 * 需要 .env 中配置 ANTHROPIC_BASE_URL / ANTHROPIC_AUTH_TOKEN / ANTHROPIC_MODEL，并已构建沙箱镜像。
 *
 * 整条链路都是真的：HTTP 接口 → Docker 沙箱 → runner → 模型网关，
 * runner 通过 host.docker.internal 回调本测试起的后端，把会话记录写进测试库。
 */
if (existsSync('.env')) process.loadEnvFile('.env')
const enabled = process.env.RUN_LLM_TESTS === '1'

const { db, pool } = createDb(TEST_DATABASE_URL)
const sandbox = new DockerSandboxProvider({ image: process.env.SANDBOX_IMAGE ?? 'v-code-sandbox:dev', namePrefix: 'vcode-test-sbx-' })
let server: Server
let base = ''
let projectId = ''

async function api(path: string, init?: { method?: string; body?: unknown }) {
  const res = await fetch(`${base}${path}`, {
    method: init?.method ?? 'GET',
    headers: { 'content-type': 'application/json' },
    body: init?.body ? JSON.stringify(init.body) : undefined,
  })
  return res
}

async function chat(threadId: string, prompt: string) {
  const res = await api('/api/agent/sandbox/chat', { method: 'POST', body: { sessionId: projectId, threadId, prompt } })
  const text = await res.text()
  const chunks = text
    .split('\n\n')
    .filter((s) => s.startsWith('data: ') && s !== 'data: [DONE]')
    .map((s) => JSON.parse(s.slice(6)))
  return { status: res.status, chunks, reply: chunks.filter((c) => c.type === 'text-delta').map((c) => c.delta).join('') }
}

beforeAll(async () => {
  if (!enabled) return
  await db.execute(sql`truncate users, projects, threads, conversations, messages, claude_session_entries cascade`)
  // 先占一个端口，再用这个端口作为回调地址创建应用；监听所有网卡，容器才能通过 host.docker.internal 访问到
  server = createServer()
  server.listen(0, '0.0.0.0')
  await new Promise((r) => server.once('listening', r))
  const port = (server.address() as AddressInfo).port
  base = `http://127.0.0.1:${port}`
  server.on(
    'request',
    createApp({
      db,
      sandbox,
      gateway: { baseUrl: process.env.ANTHROPIC_BASE_URL!, authToken: process.env.ANTHROPIC_AUTH_TOKEN! },
      model: process.env.ANTHROPIC_MODEL!,
      sessionStore: createSessionStoreRepository(db),
      tokens: createSessionStoreTokens(TEST_TOKEN_SECRET),
      sandboxCallbackBaseUrl: `http://host.docker.internal:${port}`,
    }),
  )
})

afterAll(async () => {
  if (projectId) await sandbox.remove(projectId)
  server?.close()
  await pool.end()
})

describe.runIf(enabled)('agent end to end', () => {
  it('remembers the previous turn after the sandbox is destroyed', async () => {
    projectId = ((await (await api('/api/projects', { method: 'POST', body: { name: 'e2e' } })).json()) as any).data.project.projectId
    const threadId = ((await (await api(`/api/projects/${projectId}/threads`, { method: 'POST', body: {} })).json()) as any).data.thread.threadId

    const first = await chat(threadId, 'Create a file named secret.txt whose content is exactly: blue whale. Then reply only "ok".')
    if (first.chunks.some((c) => c.type === 'error')) console.error(JSON.stringify(first.chunks).slice(0, 2000))
    expect(first.status).toBe(200)
    expect(first.chunks.at(-1)).toMatchObject({ type: 'finish', finishReason: 'stop' })
    expect(first.chunks.some((c) => c.type === 'tool-input-available')).toBe(true)

    // 会话记录是 runner 在运行中通过 sessionStore 写回来的，不是结束后一次性交的
    const [{ count }] = (await db.select({ count: sql<number>`count(*)::int` }).from(claudeSessionEntries).where(eq(claudeSessionEntries.threadId, threadId))) as [{ count: number }]
    expect(count).toBeGreaterThan(0)

    let content = ''
    for await (const c of sandbox.exec(projectId, 'cat secret.txt')) if (c.type === 'stdout') content += c.data
    expect(content.trim()).toBe('blue whale')

    // 密钥只存在于 runner 进程的环境里：不会留在容器环境变量、主进程环境、文件或会话记录里
    const probe = process.env.ANTHROPIC_AUTH_TOKEN!.slice(-12)
    let leaked = ''
    for await (const c of sandbox.exec(
      projectId,
      `env | grep -F '${probe}'; tr '\\0' '\\n' < /proc/1/environ | grep -F '${probe}'; grep -rlF '${probe}' /workspace /home/node 2>/dev/null; true`,
    )) {
      if (c.type === 'stdout') leaked += c.data
    }
    expect(leaked).toBe('')
    const entries = await db.select({ entry: claudeSessionEntries.entry }).from(claudeSessionEntries)
    expect(JSON.stringify(entries)).not.toContain(probe)

    // 销毁沙箱：AI 的记忆只能从数据库恢复
    await sandbox.remove(projectId)
    const second = await chat(threadId, 'What exact content did I ask you to write into secret.txt? Do not read any file; answer from memory with the content only.')
    if (second.chunks.some((c) => c.type === 'error')) console.error(JSON.stringify(second.chunks).slice(0, 2000))
    expect(second.chunks.at(-1)).toMatchObject({ type: 'finish', finishReason: 'stop' })
    expect(second.reply.toLowerCase()).toContain('blue whale')
  }, 300_000)
})
