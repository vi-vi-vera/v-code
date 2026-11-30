import type { ExecChunk, SandboxProvider } from '../sandbox/types.js'
import {
  commandToShell,
  PREVIEW_PORT,
  previewBase,
  quoteArg,
  readManifest,
  STATIC_SERVER_PATH,
  staticServerSource,
} from './manifest.js'

/**
 * 预览服务的运行状态（对应源码 h5-preview-status.service.ts / preview-runtime-orchestrator）。
 * 简化点：状态放在进程内存，不引 Redis；服务重启后靠端口探测重新判断，不持久化。
 * dev server 由平台按清单后台拉起，不依赖 AI 在聊天里发启动指令。
 */

export type PreviewStatus = 'stopped' | 'starting' | 'running' | 'error'
export type PreviewState = {
  status: PreviewStatus
  port: number
  url: string
  entry: string
  error: string | null
}

const LOG_DIR = '/tmp/vcode'
const PID_FILE = `${LOG_DIR}/preview.pid`
const LOG_FILE = `${LOG_DIR}/preview.log`
const READY_ATTEMPTS = 15

const states = new Map<string, PreviewState>()
const starting = new Map<string, Promise<PreviewState>>()

function initialState(projectId: string): PreviewState {
  return { status: 'stopped', port: PREVIEW_PORT, url: previewBase(projectId), entry: '/', error: null }
}

async function collect(chunks: AsyncIterable<ExecChunk>) {
  let stdout = ''
  let stderr = ''
  let exitCode = -1
  for await (const chunk of chunks) {
    if (chunk.type === 'stdout') stdout += chunk.data
    else if (chunk.type === 'stderr') stderr += chunk.data
    else exitCode = chunk.code
  }
  return { stdout, stderr, exitCode }
}

/** 在沙箱里探活：curl 拿到 2xx/3xx 就算服务起来了（与源码 checkPortHealth 一致） */
async function probe(sandbox: SandboxProvider, projectId: string, port: number, entry: string) {
  const command = `curl --max-time 2 -s -o /dev/null -w '%{http_code}' 'http://127.0.0.1:${port}${entry}' || echo 000`
  const result = await collect(sandbox.exec(projectId, command))
  return /^[23]\d\d$/.test(result.stdout.trim())
}

async function stopProcess(sandbox: SandboxProvider, projectId: string) {
  const command = `if [ -f ${PID_FILE} ]; then pid=$(cat ${PID_FILE}); kill "$pid" 2>/dev/null || true; kill -- -"$pid" 2>/dev/null || true; rm -f ${PID_FILE}; fi`
  await collect(sandbox.exec(projectId, command))
}

/** 只看内存状态，不探活：反代每个资源请求都会走这里，不能每次都 curl */
export function peekPreviewState(projectId: string): PreviewState {
  return states.get(projectId) ?? initialState(projectId)
}

/** 状态接口用这个：running 时再探一次活，容器重建后能自动变回 stopped */
export async function getPreviewStatus(sandbox: SandboxProvider, projectId: string): Promise<PreviewState> {
  const state = peekPreviewState(projectId)
  if (state.status !== 'running') return state
  if (await probe(sandbox, projectId, state.port, state.entry)) return state
  const stopped: PreviewState = { ...state, status: 'stopped' }
  states.set(projectId, stopped)
  return stopped
}

async function doStart(sandbox: SandboxProvider, projectId: string, force: boolean): Promise<PreviewState> {
  const state = initialState(projectId)
  state.status = 'starting'
  states.set(projectId, state)
  try {
    await sandbox.ensure(projectId)
    const manifest = await readManifest(sandbox, projectId)
    state.port = manifest.port
    state.entry = manifest.readinessPath

    if (!force && (await probe(sandbox, projectId, state.port, state.entry))) {
      const running: PreviewState = { ...state, status: 'running' }
      states.set(projectId, running)
      return running
    }

    await stopProcess(sandbox, projectId)
    if (manifest.install?.length) {
      const installed = await collect(sandbox.exec(projectId, 'test -d node_modules'))
      if (installed.exitCode !== 0) {
        const result = await collect(sandbox.exec(projectId, `mkdir -p ${LOG_DIR} && timeout 120s ${commandToShell(manifest.install)} >> ${LOG_FILE} 2>&1`))
        if (result.exitCode !== 0) throw new Error(`依赖安装失败：${result.stderr.slice(0, 200)}`)
      }
    }

    const env = Object.entries(manifest.env ?? {})
      .map(([key, value]) => `${key}=${quoteArg(value)}`)
      .join(' ')
    // 内层 setsid 让 dev server 脱离 exec 自己的进程组，否则外层 setsid -w 会一直等它
    // 目录先建好：写成 `mkdir && nohup ... & echo $! > pid` 时 mkdir 会跟着一起被后台化，
    // 前台 echo 先执行就会报「pid 文件目录不存在」
    await collect(sandbox.exec(projectId, `mkdir -p ${LOG_DIR}`))
    // 纯静态项目没有自己的 dev server：把内置文件服务写进 /tmp（不污染工作区）再启动
    if (manifest.staticHtml) {
      const source = staticServerSource(previewBase(projectId), manifest.staticEntry ?? '/')
      const written = await collect(sandbox.exec(projectId, `cat > ${STATIC_SERVER_PATH}`, { stdin: source }))
      if (written.exitCode !== 0) throw new Error('写入静态预览服务失败')
    }
    const command = `nohup setsid env HOST=0.0.0.0 PORT=${state.port} ${env} ${commandToShell(manifest.run)} >> ${LOG_FILE} 2>&1 < /dev/null & echo $! > ${PID_FILE}`
    const started = await collect(sandbox.exec(projectId, command))
    if (started.exitCode !== 0) throw new Error(`启动命令失败：${started.stderr.slice(0, 200)}`)

    for (let i = 0; i < READY_ATTEMPTS; i++) {
      if (await probe(sandbox, projectId, state.port, state.entry)) {
        const running: PreviewState = { ...state, status: 'running' }
        states.set(projectId, running)
        return running
      }
      await new Promise((resolve) => setTimeout(resolve, 1000))
    }
    throw new Error(`预览服务 ${READY_ATTEMPTS} 秒内没有就绪，日志在沙箱 ${LOG_FILE}`)
  } catch (err) {
    const failed: PreviewState = { ...state, status: 'error', error: err instanceof Error ? err.message : String(err) }
    states.set(projectId, failed)
    return failed
  }
}

/** 同一个项目的重复启动共用一个 Promise；force=true 用于手动「重启预览」 */
export function startPreview(sandbox: SandboxProvider, projectId: string, force = false): Promise<PreviewState> {
  const existing = starting.get(projectId)
  if (existing && !force) return existing
  const task = doStart(sandbox, projectId, force).finally(() => starting.delete(projectId))
  starting.set(projectId, task)
  return task
}

export async function stopPreview(sandbox: SandboxProvider, projectId: string): Promise<PreviewState> {
  await stopProcess(sandbox, projectId)
  const stopped = initialState(projectId)
  states.set(projectId, stopped)
  return stopped
}
