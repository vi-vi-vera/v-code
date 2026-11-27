import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { afterAll, describe, expect, it } from 'vitest'
import { runAgent } from '../src/agent/run-agent.js'
import type { AgentEvent } from '../src/agent-event.js'
import { DockerSandboxProvider } from '../src/sandbox/docker.js'

/**
 * 真实调用模型的端到端测试：会产生费用，默认跳过。
 * 运行方式：RUN_LLM_TESTS=1 pnpm vitest run test/agent.e2e.test.ts
 * 需要 .env 中配置 ANTHROPIC_BASE_URL / ANTHROPIC_AUTH_TOKEN / ANTHROPIC_MODEL。
 */
if (existsSync('.env')) process.loadEnvFile('.env')
const enabled = process.env.RUN_LLM_TESTS === '1'

const sandbox = new DockerSandboxProvider({
  image: process.env.SANDBOX_IMAGE ?? 'v-code-sandbox:dev',
  namePrefix: 'vcode-test-sbx-',
})
const projectId = randomUUID()

afterAll(async () => {
  await sandbox.remove(projectId)
})

describe.runIf(enabled)('agent end to end', () => {
  it('writes a file inside the sandbox and streams events', async () => {
    await sandbox.ensure(projectId)
    const events: AgentEvent[] = []
    const stderr: string[] = []
    for await (const e of runAgent({
      sandbox,
      projectId,
      input: {
        prompt: 'Create a file named hello.txt whose content is exactly: hi from agent (no trailing newline). Then reply "done".',
        model: process.env.ANTHROPIC_MODEL!,
      },
      gateway: { baseUrl: process.env.ANTHROPIC_BASE_URL!, authToken: process.env.ANTHROPIC_AUTH_TOKEN! },
      onStderr: (t) => stderr.push(t),
    })) {
      events.push(e)
    }

    const types = events.map((e) => e.type)
    if (types.at(-1) !== 'finish' || events.some((e) => e.type === 'error')) {
      console.error('events', JSON.stringify(events).slice(0, 2000), '\nstderr', stderr.join('').slice(0, 2000))
    }
    expect(types[0]).toBe('resume-state')
    expect(types).toContain('text-delta')
    expect(types).toContain('usage')
    expect(events.at(-1)).toEqual({ type: 'finish', reason: 'stop' })

    // 模型可能用 Write，也可能用 Bash（echo > 文件）完成任务，这里不限定具体工具，
    // 只要求：至少调用过一次工具，且每次调用都收到了对应的结果
    const calls = events.filter((e) => e.type === 'tool-call')
    const resultIds = new Set(events.flatMap((e) => (e.type === 'tool-result' ? [e.toolCallId] : [])))
    expect(calls.length).toBeGreaterThan(0)
    for (const call of calls) expect(resultIds.has(call.toolCallId)).toBe(true)

    let content = ''
    for await (const c of sandbox.exec(projectId, 'cat hello.txt')) if (c.type === 'stdout') content += c.data
    expect(content.trim()).toBe('hi from agent')

    // 密钥只存在于 runner 进程的环境里，不会留在容器配置或文件中
    let leaked = ''
    for await (const c of sandbox.exec(projectId, 'env; cat /proc/1/environ | tr "\\0" "\\n"; grep -rl "$PROBE" /workspace /home/node 2>/dev/null || true', {
      env: { PROBE: process.env.ANTHROPIC_AUTH_TOKEN!.slice(-12) },
    })) {
      if (c.type === 'stdout') leaked += c.data
    }
    expect(leaked).not.toContain('ANTHROPIC_AUTH_TOKEN')
    expect(leaked).not.toContain('/workspace/')
  }, 180_000)
})
