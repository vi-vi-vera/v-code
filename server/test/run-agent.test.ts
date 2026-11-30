import { describe, expect, it } from 'vitest'
import { runAgent } from '../src/agent/run-agent.js'
import type { AgentEvent } from '../src/agent-event.js'
import type { ExecChunk, ExecOptions, SandboxProvider } from '../src/sandbox/types.js'

/** 假沙箱：按预设顺序吐出 exec 输出，并记录调用参数 */
function fakeSandbox(chunks: ExecChunk[]) {
  const calls: { command: string; options?: ExecOptions }[] = []
  const sandbox: SandboxProvider = {
    ensure: async () => ({ id: 'c', projectId: 'p', status: 'running' }),
    get: async () => ({ id: 'c', projectId: 'p', status: 'running' }),
    remove: async () => {},
    listFiles: async () => [],
    readFile: async () => ({ content: '', size: 0, truncated: false }),
    writeFile: async () => {},
    deleteFile: async () => {},
    inspectAddress: async () => null,
    async *exec(_projectId, command, options) {
      calls.push({ command, options })
      for (const c of chunks) yield c
    },
  }
  return { sandbox, calls }
}

async function collect(iter: AsyncIterable<AgentEvent>) {
  const out: AgentEvent[] = []
  for await (const e of iter) out.push(e)
  return out
}

const gateway = { baseUrl: 'https://gateway.example', authToken: 'secret' }
const input = { prompt: '你好', model: 'm1' }

describe('runAgent', () => {
  it('sends input via stdin and gateway via env, never in the command line', async () => {
    const { sandbox, calls } = fakeSandbox([
      { type: 'stdout', data: '{"type":"finish","reason":"stop"}\n' },
      { type: 'exit', code: 0 },
    ])
    await collect(runAgent({ sandbox, projectId: 'p', input, gateway }))
    expect(calls).toHaveLength(1)
    expect(calls[0]!.options?.stdin).toBe(JSON.stringify(input))
    expect(calls[0]!.options?.env).toMatchObject({
      ANTHROPIC_BASE_URL: 'https://gateway.example',
      ANTHROPIC_AUTH_TOKEN: 'secret',
    })
    expect(calls[0]!.command).not.toContain('secret')
    expect(calls[0]!.command).not.toContain('你好')
  })

  it('reassembles events split across chunks and ignores noise lines', async () => {
    const { sandbox } = fakeSandbox([
      { type: 'stdout', data: '{"type":"text-delta","id":"a","de' },
      { type: 'stdout', data: 'lta":"你"}\nsome noise\n{"type":"text-delta","id":"a","delta":"好"}\n{"type":"fin' },
      { type: 'stderr', data: 'debug info' },
      { type: 'stdout', data: 'ish","reason":"stop"}' },
      { type: 'exit', code: 0 },
    ])
    const stderr: string[] = []
    const events = await collect(runAgent({ sandbox, projectId: 'p', input, gateway, onStderr: (t) => stderr.push(t) }))
    expect(events).toEqual([
      { type: 'text-delta', id: 'a', delta: '你' },
      { type: 'text-delta', id: 'a', delta: '好' },
      { type: 'finish', reason: 'stop' },
    ])
    expect(stderr).toEqual(['debug info'])
  })

  it('synthesizes error and finish when runner dies without finishing', async () => {
    const { sandbox } = fakeSandbox([
      { type: 'stdout', data: '{"type":"text-delta","id":"a","delta":"x"}\n' },
      { type: 'exit', code: 137 },
    ])
    const events = await collect(runAgent({ sandbox, projectId: 'p', input, gateway }))
    expect(events.slice(-2)).toEqual([
      { type: 'error', message: 'runner exited with code 137' },
      { type: 'finish', reason: 'error' },
    ])
  })

  it('reports cancellation when aborted', async () => {
    const controller = new AbortController()
    controller.abort()
    const { sandbox } = fakeSandbox([{ type: 'exit', code: 143 }])
    const events = await collect(runAgent({ sandbox, projectId: 'p', input, gateway, signal: controller.signal }))
    expect(events).toEqual([
      { type: 'error', message: 'cancelled' },
      { type: 'finish', reason: 'error' },
    ])
  })
})
