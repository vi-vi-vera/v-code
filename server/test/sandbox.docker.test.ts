import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { DockerSandboxProvider } from '../src/sandbox/docker.js'
import type { ExecChunk, SandboxProvider } from '../src/sandbox/types.js'

const IMAGE = process.env.SANDBOX_IMAGE ?? 'v-code-sandbox:dev'
const provider: SandboxProvider = new DockerSandboxProvider({ image: IMAGE, namePrefix: 'vcode-test-sbx-' })
const projectId = randomUUID()

async function collect(iter: AsyncIterable<ExecChunk>) {
  const chunks: ExecChunk[] = []
  for await (const c of iter) chunks.push(c)
  const text = (type: 'stdout' | 'stderr') =>
    chunks.flatMap((c) => (c.type === type ? [c.data] : [])).join('')
  const exit = chunks.find((c) => c.type === 'exit')
  return { chunks, stdout: text('stdout'), stderr: text('stderr'), code: exit?.type === 'exit' ? exit.code : null }
}

beforeAll(async () => {
  await provider.ensure(projectId)
}, 60_000)

afterAll(async () => {
  await provider.remove(projectId)
})

describe('DockerSandboxProvider', () => {
  it('ensure is idempotent and safe under concurrency', async () => {
    const other = randomUUID()
    try {
      const [a, b] = await Promise.all([provider.ensure(other), provider.ensure(other)])
      expect(a.id).toBe(b.id)
      expect((await provider.ensure(other)).id).toBe(a.id)
    } finally {
      await provider.remove(other)
    }
  }, 60_000)

  it('runs a command and separates stdout, stderr and exit code', async () => {
    const r = await collect(provider.exec(projectId, 'echo out; echo err >&2; exit 3'))
    expect(r.stdout).toBe('out\n')
    expect(r.stderr).toBe('err\n')
    expect(r.code).toBe(3)
    expect(r.chunks.at(-1)?.type).toBe('exit')
  })

  it('runs as non-root in /workspace and keeps files between commands', async () => {
    const r = await collect(provider.exec(projectId, 'whoami; pwd; echo hi > a.txt'))
    expect(r.stdout).toBe('node\n/workspace\n')
    expect((await collect(provider.exec(projectId, 'cat a.txt'))).stdout).toBe('hi\n')
  })

  it('passes cwd and env', async () => {
    const r = await collect(provider.exec(projectId, 'pwd; echo $GREETING', { cwd: '/tmp', env: { GREETING: '你好' } }))
    expect(r.stdout).toBe('/tmp\n你好\n')
  })

  it('writes stdin and closes it', async () => {
    const big = 'x'.repeat(200_000)
    const r = await collect(provider.exec(projectId, 'wc -c; ', { stdin: big }))
    expect(r.stdout.trim()).toBe('200000')
    const utf8 = await collect(provider.exec(projectId, 'cat', { stdin: '{"prompt":"你好"}\n' }))
    expect(utf8.stdout).toBe('{"prompt":"你好"}\n')
  })

  it('streams output while the command is still running', async () => {
    const started = Date.now()
    let firstAt = 0
    for await (const c of provider.exec(projectId, 'echo first; sleep 1.5; echo second')) {
      if (c.type === 'stdout' && !firstAt) firstAt = Date.now() - started
    }
    expect(firstAt).toBeLessThan(1000)
  })

  it('abort kills the whole process group', async () => {
    const controller = new AbortController()
    const started = Date.now()
    const iter = provider.exec(projectId, 'sleep 300 & sleep 300; echo never', { signal: controller.signal })
    setTimeout(() => controller.abort(), 500)
    const r = await collect(iter)

    expect(Date.now() - started).toBeLessThan(5000)
    expect(r.stdout).not.toContain('never')
    expect(r.code).not.toBe(0)
    // 只统计本测试启动的 sleep 300；容器主进程 sleep infinity 不算
    const ps = await collect(provider.exec(projectId, 'pgrep -fc "^sleep 300$" || true'))
    expect(ps.stdout.trim()).toBe('0')
  })

  it('aborting one command does not affect another running command', async () => {
    const controller = new AbortController()
    const victim = collect(provider.exec(projectId, 'sleep 300', { signal: controller.signal }))
    const survivor = collect(provider.exec(projectId, 'sleep 1.5; echo alive'))
    setTimeout(() => controller.abort(), 300)
    await victim
    expect((await survivor).stdout).toBe('alive\n')
  })

  it('is restarted by ensure after being stopped', async () => {
    const other = randomUUID()
    const Docker = (await import('dockerode')).default
    try {
      const info = await provider.ensure(other)
      await new Docker().getContainer(info.id).stop({ t: 0 })
      expect((await provider.get(other))?.status).toBe('stopped')
      expect((await provider.ensure(other)).status).toBe('running')
      expect((await collect(provider.exec(other, 'echo ok'))).stdout).toBe('ok\n')
    } finally {
      await provider.remove(other)
    }
  }, 60_000)

  it('exec on a missing sandbox throws, remove is idempotent', async () => {
    const missing = randomUUID()
    await expect(collect(provider.exec(missing, 'true'))).rejects.toThrow(/sandbox not found/)
    await provider.remove(missing)
    expect(await provider.get(missing)).toBeNull()
  })
})
