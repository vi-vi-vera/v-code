import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { PassThrough, type Duplex } from 'node:stream'
import Docker from 'dockerode'
import {
  SandboxNotFoundError,
  type ExecChunk,
  type ExecOptions,
  type SandboxInfo,
  type SandboxProvider,
  type WorkspaceFile,
  type WorkspaceFileContent,
} from './types.js'
import { IGNORE_DIRS, MAX_TEXT_BYTES, normalizeWorkspacePath, shellQuote } from '../workspace/paths.js'

const LABEL_MANAGED = 'v-code.managed'
const LABEL_PROJECT = 'v-code.project-id'
const SANDBOX_USER = 'node'
export const WORKDIR = '/workspace'

export type DockerSandboxOptions = {
  image: string
  /** 容器名前缀，测试时用不同前缀，避免和开发中的沙箱冲突 */
  namePrefix?: string
  memoryBytes?: number
  nanoCpus?: number
  pidsLimit?: number
  /** 容器化部署时加入的 Docker 网络；不填则用 Docker 默认网络（本地开发） */
  network?: string
  docker?: Docker
}

export class DockerSandboxProvider implements SandboxProvider {
  private readonly docker: Docker
  private readonly prefix: string
  private readonly pending = new Map<string, Promise<SandboxInfo>>()

  constructor(private readonly options: DockerSandboxOptions) {
    this.docker = options.docker ?? new Docker()
    this.prefix = options.namePrefix ?? 'vcode-sbx-'
  }

  private containerName(projectId: string) {
    return `${this.prefix}${projectId}`
  }

  async get(projectId: string): Promise<SandboxInfo | null> {
    try {
      const info = await this.docker.getContainer(this.containerName(projectId)).inspect()
      return { id: info.Id, projectId, status: info.State.Running ? 'running' : 'stopped' }
    } catch (err) {
      if (isNotFound(err)) return null
      throw err
    }
  }

  ensure(projectId: string): Promise<SandboxInfo> {
    // 同一个项目的并发调用共用同一个 Promise，避免重复创建容器
    const existing = this.pending.get(projectId)
    if (existing) return existing
    const task = this.doEnsure(projectId).finally(() => this.pending.delete(projectId))
    this.pending.set(projectId, task)
    return task
  }

  private async doEnsure(projectId: string): Promise<SandboxInfo> {
    const current = await this.get(projectId)
    if (current?.status === 'running') return current
    if (current) {
      await this.docker.getContainer(current.id).start()
      return { ...current, status: 'running' }
    }

    const container = await this.docker.createContainer({
      name: this.containerName(projectId),
      Image: this.options.image,
      // 让容器一直运行；具体命令通过 exec 进入容器执行
      Cmd: ['sleep', 'infinity'],
      WorkingDir: WORKDIR,
      User: SANDBOX_USER,
      Labels: { [LABEL_MANAGED]: 'true', [LABEL_PROJECT]: projectId },
      HostConfig: {
        Memory: this.options.memoryBytes ?? 1024 * 1024 * 1024,
        NanoCpus: this.options.nanoCpus ?? 1_000_000_000,
        PidsLimit: this.options.pidsLimit ?? 512,
        CapDrop: ['ALL'],
        SecurityOpt: ['no-new-privileges'],
        Init: true,
        // 让容器里能用 host.docker.internal 访问宿主机（本地开发时 runner 回调后端）
        ExtraHosts: ['host.docker.internal:host-gateway'],
      },
      // 容器化部署时加入平台网络，沙箱就能用 http://server:4000 回调后端
      ...(this.options.network
        ? { NetworkingConfig: { EndpointsConfig: { [this.options.network]: {} } } }
        : {}),
    })
    await container.start()
    return { id: container.id, projectId, status: 'running' }
  }

  async *exec(projectId: string, command: string, options: ExecOptions = {}): AsyncIterable<ExecChunk> {
    const sandbox = await this.get(projectId)
    if (sandbox?.status !== 'running') throw new SandboxNotFoundError(projectId)
    if (options.signal?.aborted) {
      yield { type: 'exit', code: 130 }
      return
    }

    const container = this.docker.getContainer(sandbox.id)
    const pidFile = `/tmp/.vcode-exec-${randomUUID()}.pid`

    // setsid -w：让命令运行在一个新的进程组里，等它结束并返回它的退出码。
    // 进程组号（= 这个 bash 的 PID）写进 pidFile，取消时据此结束整组进程，包括命令启动的子进程。
    // 用户命令通过位置参数 $1 传入，不拼进字符串，避免引号转义问题。
    const wrapper = `echo $$ > ${pidFile}; trap 'rm -f ${pidFile}' EXIT; eval "$1"`
    const hasStdin = options.stdin !== undefined
    const exec = await container.exec({
      Cmd: ['setsid', '-w', 'bash', '-lc', wrapper, '_', command],
      WorkingDir: options.cwd ?? WORKDIR,
      Env: Object.entries(options.env ?? {}).map(([k, v]) => `${k}=${v}`),
      AttachStdin: hasStdin,
      AttachStdout: true,
      AttachStderr: true,
    })
    const stream = (await exec.start({ hijack: true, stdin: hasStdin })) as Duplex
    if (hasStdin) {
      // hijack 模式下 stream 是双向的：写入的数据进入命令的标准输入；end() 让命令读到输入结束
      stream.end(options.stdin)
    }

    // Docker 把 stdout 和 stderr 混在同一条流里（每段前带 8 字节的头），demuxStream 负责拆开
    const stdout = new PassThrough()
    const stderr = new PassThrough()
    this.docker.modem.demuxStream(stream, stdout, stderr)

    const queue: ExecChunk[] = []
    let wake: (() => void) | null = null
    let ended = false
    const notify = () => wake?.()
    stdout.on('data', (b: Buffer) => {
      queue.push({ type: 'stdout', data: b.toString('utf8') })
      notify()
    })
    stderr.on('data', (b: Buffer) => {
      queue.push({ type: 'stderr', data: b.toString('utf8') })
      notify()
    })
    const finish = () => {
      ended = true
      notify()
    }
    stream.on('end', finish)
    stream.on('close', finish)
    stream.on('error', finish)

    const onAbort = () => {
      this.killProcessGroup(container, pidFile).catch(() => stream.destroy())
    }
    options.signal?.addEventListener('abort', onAbort, { once: true })

    try {
      while (true) {
        if (queue.length > 0) {
          yield queue.shift()!
          continue
        }
        if (ended) break
        await new Promise<void>((resolve) => (wake = resolve))
        wake = null
      }
      const { ExitCode } = await exec.inspect()
      yield { type: 'exit', code: ExitCode ?? -1 }
    } finally {
      options.signal?.removeEventListener('abort', onAbort)
      stream.destroy()
    }
  }

  private async killProcessGroup(container: Docker.Container, pidFile: string) {
    // 必须用和命令相同的用户：容器去掉了所有特权，root 也无权给其他用户的进程发信号
    const killer = await container.exec({
      Cmd: ['bash', '-c', `pgid=$(cat ${pidFile} 2>/dev/null) && kill -TERM -- -"$pgid"; rm -f ${pidFile}`],
      User: SANDBOX_USER,
    })
    await killer.start({ Detach: true })
  }

  async listFiles(projectId: string): Promise<WorkspaceFile[]> {
    const ignores = IGNORE_DIRS.map((dir) => `-not -path '*/${dir}/*'`).join(' ')
    const result = await collect(this.exec(projectId, `find . -type f ${ignores} -printf '%P\\t%s\\n' | LC_ALL=C sort`))
    if (result.exitCode !== 0) throw new Error(`读取文件列表失败：${result.stderr.slice(0, 200)}`)
    return result.stdout
      .split('\n')
      .filter(Boolean)
      .map((line) => {
        const tab = line.lastIndexOf('\t')
        return { path: line.slice(0, tab), size: Number.parseInt(line.slice(tab + 1), 10) || 0 }
      })
  }

  async readFile(projectId: string, filePath: string): Promise<WorkspaceFileContent> {
    const normalized = normalizeWorkspacePath(filePath)
    const quoted = shellQuote(normalized)
    const stat = await collect(this.exec(projectId, `stat -c %s -- ${quoted}`))
    if (stat.exitCode !== 0) throw new Error('文件不存在或无法读取')
    const size = Number.parseInt(stat.stdout.trim(), 10)
    if (!Number.isFinite(size)) throw new Error('无法读取文件大小')

    // 内容走 base64：文本里的字节不会被 shell、Docker 流或 UTF-8 解码悄悄改变
    const raw = await collect(this.exec(projectId, `head -c ${MAX_TEXT_BYTES} -- ${quoted} | base64 -w0`))
    if (raw.exitCode !== 0) throw new Error('读取文件内容失败')
    const bytes = Buffer.from(raw.stdout.trim(), 'base64')
    const truncated = size > MAX_TEXT_BYTES
    let content = bytes.toString('utf8')
    if (truncated) content = content.replace(/\uFFFD$/, '') // 截断可能切在半个 UTF-8 字符上
    if (bytes.includes(0) || content.includes('\uFFFD')) throw new Error('二进制文件不支持在线编辑')
    return { content, size, truncated }
  }

  async writeFile(projectId: string, filePath: string, content: string): Promise<void> {
    const normalized = normalizeWorkspacePath(filePath)
    const dir = path.posix.dirname(normalized)
    const makeDir = dir === '.' ? ':' : `mkdir -p -- ${shellQuote(dir)}`
    const result = await collect(this.exec(projectId, `${makeDir} && cat > ${shellQuote(normalized)}`, { stdin: content }))
    if (result.exitCode !== 0) throw new Error(`写入失败：${result.stderr.slice(0, 200)}`)
  }

  async deleteFile(projectId: string, filePath: string): Promise<void> {
    const result = await collect(this.exec(projectId, `rm -f -- ${shellQuote(normalizeWorkspacePath(filePath))}`))
    if (result.exitCode !== 0) throw new Error(`删除失败：${result.stderr.slice(0, 200)}`)
  }

  async inspectAddress(projectId: string): Promise<string | null> {
    const sandbox = await this.get(projectId)
    if (sandbox?.status !== 'running') return null
    const info = await this.docker.getContainer(sandbox.id).inspect()
    const networks = info.NetworkSettings?.Networks ?? {}
    // 部署栈里优先取平台网络的 IP；本地开发没有指定网络就用默认 bridge 的
    const preferred = this.options.network ? networks[this.options.network] : undefined
    return (preferred ?? Object.values(networks)[0])?.IPAddress || null
  }

  async remove(projectId: string): Promise<void> {
    try {
      await this.docker.getContainer(this.containerName(projectId)).remove({ force: true })
    } catch (err) {
      if (!isNotFound(err)) throw err
    }
  }
}

/** 文件接口都是「一条命令、等结果」，把 exec 的流式输出收成一段字符串 */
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

function isNotFound(err: unknown) {
  return typeof err === 'object' && err !== null && 'statusCode' in err && err.statusCode === 404
}
