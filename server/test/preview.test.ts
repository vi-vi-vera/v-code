import { sql } from 'drizzle-orm'
import request from 'supertest'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { createDb } from '../src/db/client.js'
import { commandToShell, readManifest } from '../src/preview/manifest.js'
import type { ExecChunk, ExecOptions, SandboxProvider, WorkspaceFile, WorkspaceFileContent } from '../src/sandbox/types.js'
import { TEST_DATABASE_URL } from './global-setup.js'
import { chatDeps, uuid } from './helpers.js'

const { db, pool } = createDb(TEST_DATABASE_URL)
afterAll(() => pool.end())

beforeEach(async () => {
  await db.execute(sql`truncate users, projects, threads, conversations, messages, claude_session_entries, versions cascade`)
})

/** 假沙箱：文件来自内存，exec 只关心「探活」和「启动命令」，不真的起服务 */
class PreviewSandbox implements SandboxProvider {
  files = new Map<string, string>()
  commands: string[] = []
  address: string | null = null
  healthy = true
  /** 让第一次探活失败，从而真的走一遍启动命令 */
  firstProbeFails = false

  async ensure(projectId: string) {
    return { id: `c-${projectId}`, projectId, status: 'running' as const }
  }
  async get(projectId: string) {
    return { id: `c-${projectId}`, projectId, status: 'running' as const }
  }
  async remove() {}
  async listFiles(): Promise<WorkspaceFile[]> {
    return [...this.files.keys()].map((path) => ({ path, size: 0 }))
  }
  async readFile(_projectId: string, filePath: string): Promise<WorkspaceFileContent> {
    const content = this.files.get(filePath)
    if (content === undefined) throw new Error('文件不存在')
    return { content, size: Buffer.byteLength(content), truncated: false }
  }
  async writeFile(_projectId: string, filePath: string, content: string) {
    this.files.set(filePath, content)
  }
  async deleteFile(_projectId: string, filePath: string) {
    this.files.delete(filePath)
  }
  async inspectAddress() {
    return this.address
  }
  async *exec(_projectId: string, command: string, _options?: ExecOptions): AsyncIterable<ExecChunk> {
    this.commands.push(command)
    let stdout = ''
    if (command.includes('%{http_code}')) {
      if (this.firstProbeFails) {
        this.firstProbeFails = false
        stdout = '000'
      } else {
        stdout = this.healthy ? '200' : '000'
      }
    }
    yield { type: 'stdout', data: stdout }
    yield { type: 'exit', code: 0 }
  }
}

async function seed(sandbox: PreviewSandbox) {
  const app = createApp(chatDeps(db, sandbox))
  const res = await request(app).post('/api/projects').send({ name: 'demo' })
  return { app, projectId: res.body.data.project.projectId as string }
}

describe('预览启动清单', () => {
  it('按 package.json 推断 Vite 默认命令，自动带 --base', async () => {
    const sandbox = new PreviewSandbox()
    sandbox.files.set('package.json', JSON.stringify({ scripts: { dev: 'vite' }, devDependencies: { vite: '^7' } }))
    const manifest = await readManifest(sandbox, uuid())
    expect(manifest.port).toBe(3000)
    expect(manifest.run).toContain('--base')
    expect(commandToShell(manifest.run)).toContain('--host')
  })

  it('.vcode.json 可以覆盖默认，命令白名单拒绝 bash', async () => {
    const sandbox = new PreviewSandbox()
    sandbox.files.set('.vcode.json', JSON.stringify({ run: ['npm', 'run', 'start'], port: 4000 }))
    const manifest = await readManifest(sandbox, uuid())
    expect(manifest.port).toBe(4000)
    expect(() => commandToShell(['bash', '-c', 'echo hi'])).toThrow('不允许的启动命令')
  })

  it('没有 package.json 但有 HTML 时用内置静态服务兜底', async () => {
    const sandbox = new PreviewSandbox()
    sandbox.files.set('algorithm-practice.html', '<html></html>')
    sandbox.files.set('two_sum.js', 'console.log(1)')
    const manifest = await readManifest(sandbox, uuid())
    expect(manifest.staticHtml).toBe(true)
    expect(manifest.staticEntry).toBe('/algorithm-practice.html')
    expect(commandToShell(manifest.run)).toContain('/tmp/vcode/static-server.js')
  })

  it('清单模板里的 __PROJECT_ID__ 会被替换成真实项目 ID', async () => {
    const sandbox = new PreviewSandbox()
    const projectId = uuid()
    sandbox.files.set('.vcode.json', JSON.stringify({
      run: ['npm', 'run', 'dev', '--', '--base', '/preview/__PROJECT_ID__/'],
      port: 3000,
    }))
    const manifest = await readManifest(sandbox, projectId)
    expect(manifest.run).toContain(`/preview/${projectId}/`)
    expect(commandToShell(manifest.run)).not.toContain('__PROJECT_ID__')
  })

  it('静态项目优先以 index.html 为入口', async () => {
    const sandbox = new PreviewSandbox()
    sandbox.files.set('algorithm-practice.html', '<html></html>')
    sandbox.files.set('index.html', '<html>index</html>')
    const manifest = await readManifest(sandbox, uuid())
    expect(manifest.staticEntry).toBe('/index.html')
  })
})

describe('预览状态与反代', () => {
  it('纯 HTML 项目也能启动：写入 /tmp 静态服务并返回 running', async () => {
    const sandbox = new PreviewSandbox()
    sandbox.files.set('algorithm-practice.html', '<html><head></head><body>hi</body></html>')
    sandbox.firstProbeFails = true
    const { app, projectId } = await seed(sandbox)

    const started = await request(app).post(`/api/preview/${projectId}/start`)
    expect(started.body.data.status).toBe('running')
    expect(sandbox.commands.some((c) => c.includes('cat > /tmp/vcode/static-server.js'))).toBe(true)
  })

  it('启动后变成 running，URL 由后端下发；停止后回到 stopped', async () => {
    const sandbox = new PreviewSandbox()
    sandbox.files.set('package.json', JSON.stringify({ scripts: { dev: 'vite' }, devDependencies: { vite: '^7' } }))
    const { app, projectId } = await seed(sandbox)
    sandbox.firstProbeFails = true

    const started = await request(app).post(`/api/preview/${projectId}/start`)
    expect(started.body.data).toMatchObject({ status: 'running', url: `/preview/${projectId}/`, port: 3000 })
    expect(sandbox.commands.some((c) => c.includes('nohup setsid'))).toBe(true)
    expect(sandbox.commands.some((c) => c.includes('--base'))).toBe(true)

    const status = await request(app).get(`/api/preview/${projectId}`)
    expect(status.body.data.status).toBe('running')

    const stopped = await request(app).post(`/api/preview/${projectId}/stop`)
    expect(stopped.body.data.status).toBe('stopped')
  })

  it('没有启动时反代返回 503；启动后但沙箱地址不可用时返回 502', async () => {
    const sandbox = new PreviewSandbox()
    sandbox.files.set('package.json', JSON.stringify({ scripts: { dev: 'vite' }, devDependencies: { vite: '^7' } }))
    const { app, projectId } = await seed(sandbox)

    expect((await request(app).get(`/preview/${projectId}/`)).status).toBe(503)
    await request(app).post(`/api/preview/${projectId}/start`)
    expect((await request(app).get(`/preview/${projectId}/`)).status).toBe(502)
  })

  it('别人的项目 / 不存在的预览都返回 404', async () => {
    const sandbox = new PreviewSandbox()
    const { app } = await seed(sandbox)
    const missing = '00000000-0000-4000-8000-000000000000'
    expect((await request(app).get(`/api/preview/${missing}`)).status).toBe(404)
    expect((await request(app).get(`/preview/${missing}/`)).status).toBe(404)
  })
})
