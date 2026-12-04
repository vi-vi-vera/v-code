import { z } from 'zod'
import type { SandboxProvider } from '../sandbox/types.js'

/**
 * 预览启动清单（对应参考项目的启动清单文件）。
 * 简化点：用 JSON 而不是源码自研的类 TOML 解析；命令是数组，逐项转义后拼进 shell。
 * 平台会按 package.json 推断默认值，只有推断不了时才需要项目根放 .vcode.json。
 */

export const PREVIEW_PORT = 3000
export const MANIFEST_FILE = '.vcode.json'
/** 纯静态 HTML 项目的内置文件服务（放在 /tmp，不污染用户工作区） */
export const STATIC_SERVER_PATH = '/tmp/vcode/static-server.js'

const manifestSchema = z.object({
  /** 安装依赖；数组形式，例如 ["npm", "install"] */
  install: z.array(z.string().min(1)).optional(),
  /** 启动 dev server；数组形式，例如 ["npm", "run", "dev"] */
  run: z.array(z.string().min(1)).min(1),
  /** 构建静态站点；数组形式，例如 ["npm", "run", "build"]。不写则按 package.json 推断 */
  build: z.array(z.string().min(1)).min(1).optional(),
  /** 构建产物相对 /workspace 的目录，默认 dist */
  outputDir: z.string().min(1).optional(),
  port: z.number().int().min(1).max(65535).default(PREVIEW_PORT),
  env: z.record(z.string(), z.string()).optional(),
  readinessPath: z.string().min(1).default('/'),
})

/** staticHtml / staticEntry 是平台推断出来的内部标记，不来自 .vcode.json */
export type PreviewManifest = z.infer<typeof manifestSchema> & {
  staticHtml?: boolean
  staticEntry?: string
}

// 与源码一致：只允许包管理器/解释器作为命令开头，避免清单里塞任意 shell
export const ALLOWED_BINARIES = new Set([
  'npm', 'pnpm', 'yarn', 'npx', 'node', 'python', 'python3', 'pip', 'pip3', 'uv', 'uvicorn', 'go', 'bun', 'echo', 'env',
])

/** 单个参数的 shell 转义；命令数组不经过 eval 之外的拼接 */
export function quoteArg(value: string) {
  if (/[\r\n\u0000]/.test(value)) throw new Error('启动命令不能包含换行或空字节')
  return `'${value.replace(/'/g, "'\\''")}'`
}

export function commandToShell(args: string[]) {
  const binary = args[0]
  if (!binary || !ALLOWED_BINARIES.has(binary)) throw new Error(`不允许的启动命令：${binary ?? '(空)'}`)
  return args.map(quoteArg).join(' ')
}

/** 同源路径反代的前缀：Vite 必须用 --base 才能把资源 URL 都带上这个前缀 */
export function previewBase(projectId: string) {
  return `/preview/${projectId}/`
}

/**
 * 纯静态 HTML 项目的内置文件服务：只用 Node 内置模块，不装依赖。
 * 返回 HTML 时注入 <base> 并把以 / 开头的资源路径补上预览前缀，
 * 这样 iframe 里的相对/绝对资源请求都会落回 /preview/{projectId}/ 反代。
 */
export function staticServerSource(basePath: string, entryPath: string) {
  return `const http = require('http')
const fs = require('fs')
const path = require('path')
const root = '/workspace'
const entry = ${JSON.stringify(entryPath)}
const base = ${JSON.stringify(basePath)}
const port = Number(process.env.PORT || 3000)
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.gif': 'image/gif', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.map': 'application/json' }
const firstHtml = () => {
  const list = fs.readdirSync(root).filter((f) => f.toLowerCase().endsWith('.html')).sort()
  return list.includes('index.html') ? '/index.html' : (list[0] ? '/' + list[0] : '/index.html')
}
http.createServer((req, res) => {
  let pathname
  try { pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname) }
  catch { res.writeHead(400); res.end(); return }
  if (pathname === '/' || pathname === '') pathname = entry || firstHtml()
  const file = path.resolve(root, '.' + pathname)
  if (!file.startsWith(root + '/') || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
    res.writeHead(404); res.end('Not found'); return
  }
  let body = fs.readFileSync(file)
  if (path.extname(file).toLowerCase() === '.html') {
    body = Buffer.from(body.toString('utf8')
      // 顺序不能反：先改写页面里的绝对路径，再注入 <base>，否则刚注入的 base 会被自己再改写一次
      .replace(/(src|href)=["']\\/(?!\\/)([^"']*)["']/g, '$1="' + base + '$2"')
      .replace(/<head([^>]*)>/i, '<head$1><base href="' + base + '">'))
  }
  res.writeHead(200, { 'content-type': types[path.extname(file).toLowerCase()] || 'application/octet-stream' })
  res.end(body)
}).listen(port, '0.0.0.0')
`
}

type PackageJson = {
  scripts?: Record<string, string>
  dependencies?: Record<string, string>
  devDependencies?: Record<string, string>
}

/** 清单优先；没有就按 package.json 的 dev 脚本推断（Vite 项目自动带 --base） */
export async function readManifest(sandbox: SandboxProvider, projectId: string): Promise<PreviewManifest> {
  try {
    const raw = await sandbox.readFile(projectId, MANIFEST_FILE)
    const parsed = manifestSchema.parse(JSON.parse(raw.content))
    // 模板里的 __PROJECT_ID__ 由平台替换，LLM 不需要知道真实项目 ID
    return { ...parsed, run: parsed.run.map((arg) => arg.replaceAll('__PROJECT_ID__', projectId)) }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    // 没有清单是正常情况，只有清单存在却写错时才提醒
    if (!message.includes('文件不存在')) console.warn('[preview] .vcode.json 无法解析，改用默认推断', message)
  }

  let pkgRaw: string
  try {
    pkgRaw = (await sandbox.readFile(projectId, 'package.json')).content
  } catch {
    // 没有 package.json：AI 常生成纯 HTML + JS，用内置静态文件服务兜底
    const files = await sandbox.listFiles(projectId)
    const htmlFiles = files.filter((file) => file.path.toLowerCase().endsWith('.html'))
    // 生成规则要求静态入口固定 index.html；存量项目没有时才退回第一个 .html
    const html = htmlFiles.find((file) => file.path.toLowerCase() === 'index.html') ?? htmlFiles[0]
    if (!html) throw new Error('项目里既没有 dev 脚本也没有 HTML 文件，请在 .vcode.json 里写 run 命令')
    return {
      run: ['node', STATIC_SERVER_PATH],
      port: PREVIEW_PORT,
      readinessPath: '/',
      staticHtml: true,
      staticEntry: `/${html.path}`,
    }
  }

  const pkg = JSON.parse(pkgRaw) as PackageJson
  if (!pkg.scripts?.dev) throw new Error('项目里没有 dev 脚本，请在 .vcode.json 里写 run 命令')
  const isVite = !!(pkg.devDependencies?.vite ?? pkg.dependencies?.vite)
  const run = ['npm', 'run', 'dev', '--', '--host', '0.0.0.0', '--port', String(PREVIEW_PORT)]
  if (isVite) run.push('--base', previewBase(projectId))
  return { run, install: ['npm', 'install'], port: PREVIEW_PORT, readinessPath: '/' }
}
