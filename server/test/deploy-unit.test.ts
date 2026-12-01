import { gzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { mimeFromPath, extractArchive, safeDeployPath } from '../src/deploy/archive.js'
import { readBuildPlan } from '../src/deploy/build-plan.js'
import { deployHash, deployUrl } from '../src/deploy/service.js'
import type { ExecChunk, SandboxProvider, WorkspaceFile } from '../src/sandbox/types.js'
import { makeTar } from './tar.js'

/** 只按内存里的文件表响应 readFile/listFiles，不启动 Docker */
class PlanSandbox implements SandboxProvider {
  constructor(private readonly files: Record<string, string> = {}) {}
  async ensure(projectId: string) {
    return { id: `c-${projectId}`, projectId, status: 'running' as const }
  }
  async get(projectId: string) {
    return { id: `c-${projectId}`, projectId, status: 'running' as const }
  }
  async remove() {}
  async listFiles(): Promise<WorkspaceFile[]> {
    return Object.entries(this.files).map(([path, content]) => ({ path, size: Buffer.byteLength(content) }))
  }
  async readFile(_projectId: string, filePath: string) {
    const content = this.files[filePath]
    if (content === undefined) throw new Error('文件不存在')
    return { content, size: Buffer.byteLength(content), truncated: false }
  }
  async writeFile() {}
  async deleteFile() {}
  async inspectAddress() {
    return null
  }
  async *exec(): AsyncIterable<ExecChunk> {
    yield { type: 'exit', code: 0 }
  }
}

const pkg = (extra = '') => JSON.stringify({ scripts: { build: 'vite build' }, devDependencies: { vite: '^7' }, ...JSON.parse(extra || '{}') })

describe('构建产物解包', () => {
  it('原样保留二进制字节，并按扩展名推断 MIME', () => {
    const binary = Buffer.from([0, 1, 2, 255, 0])
    const entries = extractArchive(makeTar([
      { name: 'index.html', content: Buffer.from('<h1>hi</h1>') },
      { name: 'logo.png', content: binary },
    ]))
    expect(entries.map((entry) => entry.path)).toEqual(['index.html', 'logo.png'])
    expect(entries[1]!.data.equals(binary)).toBe(true)
    expect(mimeFromPath('logo.png')).toBe('image/png')
    expect(mimeFromPath('index.html')).toBe('text/html; charset=utf-8')
  })

  it('去掉 ./ 前缀，支持 ustar prefix 与 GNU longname', () => {
    const long = `deep/${'x'.repeat(120)}/file.js`
    const entries = extractArchive(makeTar([
      { name: './a.css', content: Buffer.from('body{}') },
      { name: '@LongLink', content: Buffer.from(`${long}\0`), type: 'L' },
      { name: 'placeholder', content: Buffer.from('ok') },
    ]))
    expect(entries.map((entry) => entry.path)).toEqual(['a.css', long])
  })

  it('拒绝路径穿越、绝对路径与非 gzip 内容', () => {
    expect(() => extractArchive(makeTar([{ name: '../evil.js', content: Buffer.from('x') }]))).toThrow('穿越路径')
    expect(() => extractArchive(makeTar([{ name: '/etc/passwd', content: Buffer.from('x') }]))).toThrow('不合法的路径')
    expect(() => extractArchive(gzipSync(Buffer.from('not a tar')).toString('base64'))).not.toThrow()
    expect(() => extractArchive(Buffer.from('plain').toString('base64'))).toThrow('不是 gzip 归档')
  })

  it('超过 20MB 压缩产物直接拒绝', () => {
    // 带 gzip 魔数但压缩后仍超上限；长度检查在 gunzip 之前，避免真的造一个 gzip bomb
    const big = Buffer.concat([Buffer.from([0x1f, 0x8b]), Buffer.alloc(21 * 1024 * 1024)]).toString('base64')
    expect(() => extractArchive(big)).toThrow('超过 20MB')
  })

  it('safeDeployPath 规范化 URL 里的路径', () => {
    expect(safeDeployPath('assets/app.js')).toBe('assets/app.js')
    expect(() => safeDeployPath('assets/../secret')).toThrow('穿越路径')
  })
})

describe('构建计划三档推断', () => {
  it('清单写了 build 时完全按清单，并校验产物目录', async () => {
    const sandbox = new PlanSandbox({
      '.vcode.json': JSON.stringify({ build: ['npm', 'run', 'build'], outputDir: 'public', install: ['pnpm', 'install'] }),
      'package.json': pkg(),
    })
    expect(await readBuildPlan(sandbox, 'p1')).toMatchObject({
      mode: 'build',
      source: 'manifest',
      build: ['npm', 'run', 'build'],
      outputDir: 'public',
      install: ['pnpm', 'install'],
    })
  })

  it('没有清单但有 build 脚本：按 package.json 推断 dist 与 vite', async () => {
    const sandbox = new PlanSandbox({ 'package.json': pkg() })
    expect(await readBuildPlan(sandbox, 'p1')).toMatchObject({
      mode: 'build',
      source: 'package',
      build: ['npm', 'run', 'build'],
      outputDir: 'dist',
      vite: true,
      install: ['npm', 'install'],
    })
  })

  it('纯 HTML 项目免构建，入口优先 index.html', async () => {
    const sandbox = new PlanSandbox({ 'other.html': '<p>x</p>', 'index.html': '<p>home</p>' })
    expect(await readBuildPlan(sandbox, 'p1')).toEqual({ mode: 'static', entry: 'index.html' })
  })

  it('既没有构建命令也没有 HTML 时给出明确提示', async () => {
    await expect(readBuildPlan(new PlanSandbox({ 'app.js': 'console.log(1)' }), 'p1')).rejects.toThrow('没有构建脚本')
  })

  it('清单里产物目录含穿越路径时拒绝', async () => {
    const sandbox = new PlanSandbox({
      '.vcode.json': JSON.stringify({ build: ['npm', 'run', 'build'], outputDir: '../etc' }),
    })
    await expect(readBuildPlan(sandbox, 'p1')).rejects.toThrow('不能包含 ..')
  })
})

describe('站点地址', () => {
  it('hash 按项目派生且稳定，URL 是同源路径', () => {
    expect(deployHash('p1')).toBe(deployHash('p1'))
    expect(deployHash('p1')).not.toBe(deployHash('p2'))
    expect(deployUrl('p1')).toBe(`/deploy/${deployHash('p1')}/`)
  })
})
