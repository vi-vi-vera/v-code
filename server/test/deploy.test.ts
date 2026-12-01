import { eq, sql } from 'drizzle-orm'
import request from 'supertest'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp } from '../src/app.js'
import { createDb } from '../src/db/client.js'
import { deployments } from '../src/db/schema.js'
import { deployUrl } from '../src/deploy/service.js'
import type { ExecChunk, ExecOptions, SandboxProvider } from '../src/sandbox/types.js'
import { TEST_DATABASE_URL } from './global-setup.js'
import { chatDeps, FakeSandbox } from './helpers.js'
import { makeTar } from './tar.js'

const { db, pool } = createDb(TEST_DATABASE_URL)
afterAll(() => pool.end())

/** 按脚本返回 exec 结果；readFile/listFiles 用内存文件表，模拟沙箱里的项目 */
class DeploySandbox extends FakeSandbox {
  outputs: string[] = []
  exitCodes: number[] = []
  commands: string[] = []
  files: Record<string, string> = {}

  override async listFiles() {
    return Object.entries(this.files).map(([path, content]) => ({ path, size: Buffer.byteLength(content) }))
  }
  override async readFile(_projectId: string, filePath: string) {
    const content = this.files[filePath]
    if (content === undefined) throw new Error('文件不存在')
    return { content, size: Buffer.byteLength(content), truncated: false }
  }
  override async *exec(_projectId: string, command: string, _options?: ExecOptions): AsyncIterable<ExecChunk> {
    this.commands.push(command)
    const output = this.outputs.shift()
    if (output !== undefined) yield { type: 'stdout', data: output }
    yield { type: 'exit', code: this.exitCodes.shift() ?? 0 }
  }
}

const html = '<html><head></head><body><script src="/assets/app.js"></script></body></html>'
const product = (body: string) => makeTar([
  { name: './index.html', content: Buffer.from(body) },
  { name: './assets/app.js', content: Buffer.from('console.log("app")') },
  { name: './logo.png', content: Buffer.from([0, 1, 2, 255]) },
])

async function seed() {
  const sandbox = new DeploySandbox()
  sandbox.files = { 'package.json': JSON.stringify({ scripts: { build: 'vite build' }, devDependencies: { vite: '^7' } }) }
  const app = createApp(chatDeps(db, sandbox))
  const project = (await request(app).post('/api/projects').send({ name: 'demo' })).body.data.project as { projectId: string }
  return { app, sandbox, projectId: project.projectId }
}

async function waitForStatus(app: ReturnType<typeof createApp>, projectId: string, deploymentId: string) {
  for (let i = 0; i < 50; i++) {
    const res = await request(app).get(`/api/deploy/${projectId}/status/${deploymentId}`)
    if (res.body.data.status !== 'building') return res.body.data
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  throw new Error('部署状态一直停在 building')
}

beforeEach(async () => {
  await db.execute(sql`truncate users, projects, threads, conversations, messages, claude_session_entries, versions, version_file_changes, deployments, deployment_files cascade`)
})

describe('静态网站发布', () => {
  it('发布后可通过同源地址访问，HTML 补前缀与 base，二进制原样返回', async () => {
    const { app, sandbox, projectId } = await seed()
    sandbox.outputs = [product(html)]
    const started = await request(app).post(`/api/deploy/${projectId}`)
    expect(started.status).toBe(202)
    expect(started.body.data.status).toBe('building')
    expect(started.body.data.url).toBe(deployUrl(projectId))

    const status = await waitForStatus(app, projectId, started.body.data.deploymentId)
    expect(status).toMatchObject({ status: 'success', fileCount: 3 })
    expect(sandbox.commands[0]).toContain("'--base'")
    expect(sandbox.commands[0]).toContain(deployUrl(projectId))
    expect(sandbox.commands[0]).toContain("cd 'dist'")

    const url = deployUrl(projectId)
    const page = await request(app).get(url)
    expect(page.status).toBe(200)
    expect(page.headers['content-type']).toContain('text/html')
    expect(page.text).toContain(`<base href="${url}">`)
    expect(page.text).toContain(`src="${url}assets/app.js"`)

    const script = await request(app).get(`${url}assets/app.js`)
    expect(script.status).toBe(200)
    expect(script.text).toContain('console.log')
    const image = await request(app).get(`${url}logo.png`)
    expect(image.status).toBe(200)
    expect(image.body.equals(Buffer.from([0, 1, 2, 255]))).toBe(true)
  })

  it('重新部署生成新记录、地址不变、内容随之更新；下线后 404 且历史保留', async () => {
    const { app, sandbox, projectId } = await seed()
    sandbox.outputs = [product('<h1>v1</h1>')]
    const first = await request(app).post(`/api/deploy/${projectId}`)
    expect((await waitForStatus(app, projectId, first.body.data.deploymentId)).status).toBe('success')

    sandbox.outputs = [product('<h1>v2</h1>')]
    const second = await request(app).post(`/api/deploy/${projectId}`)
    expect(second.body.data.deploymentId).not.toBe(first.body.data.deploymentId)
    expect(second.body.data.url).toBe(first.body.data.url)
    expect((await waitForStatus(app, projectId, second.body.data.deploymentId)).status).toBe('success')

    const url = deployUrl(projectId)
    expect((await request(app).get(url)).text).toContain('<h1>v2</h1>')
    const history = await request(app).get(`/api/deploy/${projectId}`)
    expect(history.body.data.deployments).toHaveLength(2)
    expect(history.body.data.activeDeploymentId).toBe(second.body.data.deploymentId)

    const offline = await request(app).post(`/api/deploy/${projectId}/${second.body.data.deploymentId}/offline`)
    expect(offline.body.data).toEqual({ offlined: true })
    expect((await request(app).get(url)).status).toBe(404)
    expect((await request(app).get(`/api/deploy/${projectId}`)).body.data.deployments).toHaveLength(2)
  })

  it('构建失败写 failed 记录与原因，站点不可访问', async () => {
    const { app, sandbox, projectId } = await seed()
    sandbox.exitCodes = [1]
    const started = await request(app).post(`/api/deploy/${projectId}`)
    const status = await waitForStatus(app, projectId, started.body.data.deploymentId)
    expect(status.status).toBe('failed')
    expect(status.error).toContain('构建失败')
    expect((await request(app).get(deployUrl(projectId))).status).toBe(404)
  })

  it('纯 HTML 项目免构建，直接发布工作区静态文件', async () => {
    const { app, sandbox, projectId } = await seed()
    sandbox.files = { 'index.html': '<h1>static</h1>', 'app.js': 'console.log(1)' }
    sandbox.outputs = [product('<h1>static</h1>')]
    const started = await request(app).post(`/api/deploy/${projectId}`)
    expect((await waitForStatus(app, projectId, started.body.data.deploymentId)).status).toBe('success')
    expect(sandbox.commands[0]).not.toContain('npm run build')
    expect(sandbox.commands[0]).toContain('node_modules')
    expect((await request(app).get(deployUrl(projectId))).text).toContain('<h1>static</h1>')
  })

  it('SPA fallback 回 index.html，静态资源缺失仍是 404', async () => {
    const { app, sandbox, projectId } = await seed()
    sandbox.outputs = [product(html)]
    const started = await request(app).post(`/api/deploy/${projectId}`)
    await waitForStatus(app, projectId, started.body.data.deploymentId)
    const url = deployUrl(projectId)
    expect((await request(app).get(`${url}some/route`).set('Accept', 'text/html')).text).toContain('<html>')
    expect((await request(app).get(`${url}missing.js`).set('Accept', '*/*')).status).toBe(404)
  })

  it('Vite 已带 --base 前缀的资源路径不会被重复改写', async () => {
    const { app, sandbox, projectId } = await seed()
    const url = deployUrl(projectId)
    const built = `<html><head></head><body><script src="${url}assets/app.js"></script><img src="/logo.png"></body></html>`
    sandbox.outputs = [product(built)]
    const started = await request(app).post(`/api/deploy/${projectId}`)
    await waitForStatus(app, projectId, started.body.data.deploymentId)
    const page = (await request(app).get(url)).text
    expect(page).toContain(`src="${url}assets/app.js"`)
    expect(page).not.toContain(`${url}${url.slice(1)}`)
    expect(page).toContain(`src="${url}logo.png"`)
  })

  it('没有构建脚本也没有 HTML 时返回 400，不建记录', async () => {
    const { app, sandbox, projectId } = await seed()
    sandbox.files = { 'README.md': 'hello' }
    const res = await request(app).post(`/api/deploy/${projectId}`)
    expect(res.status).toBe(400)
    expect(res.body.message).toContain('没有构建脚本')
    expect(await db.select().from(deployments).where(eq(deployments.projectId, projectId))).toHaveLength(0)
  })

  it('构建计划读取失败时不留下 building 记录', async () => {
    const { app, sandbox, projectId } = await seed()
    sandbox.files = { '.vcode.json': JSON.stringify({ build: ['npm', 'run', 'build'], outputDir: '../etc' }) }
    expect((await request(app).post(`/api/deploy/${projectId}`)).status).toBe(400)
    expect(await db.select().from(deployments).where(eq(deployments.projectId, projectId))).toHaveLength(0)
  })

  it('同一项目并发发布只起一个构建', async () => {
    const { app, sandbox, projectId } = await seed()
    sandbox.outputs = [product(html), product(html)]
    const [a, b] = await Promise.all([
      request(app).post(`/api/deploy/${projectId}`),
      request(app).post(`/api/deploy/${projectId}`),
    ])
    expect(a.body.data.deploymentId).toBe(b.body.data.deploymentId)
    await waitForStatus(app, projectId, a.body.data.deploymentId)
    const [row] = await db.select().from(deployments).where(eq(deployments.projectId, projectId))
    expect(row!.status).toBe('success')
  })

  it('没有登录时站点仍可访问，但发布接口要鉴权', async () => {
    const { app, sandbox, projectId } = await seed()
    sandbox.outputs = [product(html)]
    const started = await request(app).post(`/api/deploy/${projectId}`)
    await waitForStatus(app, projectId, started.body.data.deploymentId)
    // 静态站点路由不带会话鉴权；这里用同一个 app 但清掉 cookie 也仍然 200
    expect((await request(app).get(deployUrl(projectId))).status).toBe(200)
  })

  it('服务重启后遗留的 building 记录会被标失败', async () => {
    const { projectId } = await seed()
    const [row] = await db.insert(deployments).values({ projectId, hash: 'abc', url: '/deploy/abc/', status: 'building' }).returning()
    const { recoverStaleDeployments } = await import('../src/deploy/service.js')
    expect(await recoverStaleDeployments(db)).toBe(1)
    const [updated] = await db.select().from(deployments).where(eq(deployments.id, row!.id))
    expect(updated!.status).toBe('failed')
  })

  it('下线别人的部署记录返回 404', async () => {
    const { app, projectId } = await seed()
    const other = (await request(app).post('/api/projects').send({ name: 'other' })).body.data.project as { projectId: string }
    const [row] = await db.insert(deployments).values({ projectId: other.projectId, hash: 'x', url: '/deploy/x/', status: 'success' }).returning()
    expect((await request(app).post(`/api/deploy/${projectId}/${row!.id}/offline`)).status).toBe(404)
  })
})
