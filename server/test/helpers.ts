import { randomUUID } from 'node:crypto'
import type { ChatDeps } from '../src/agent/chat.js'
import type { AuthService } from '../src/auth/service.js'
import type { Db } from '../src/db/client.js'
import type { ExecChunk, ExecOptions, SandboxProvider, WorkspaceFile, WorkspaceFileContent } from '../src/sandbox/types.js'
import { createSessionStoreRepository } from '../src/session-store/repository.js'
import { createSessionStoreTokens } from '../src/session-store/token.js'
import { MAX_TEXT_BYTES, normalizeWorkspacePath } from '../src/workspace/paths.js'

export const TEST_TOKEN_SECRET = 'test-secret-test-secret-test-secret-0123'

/**
 * 假沙箱：不启动 Docker、不调用模型，按预设脚本返回 runner 的输出。
 * 用来精确测试接口和落库逻辑，包括各种异常情况。
 */
export class FakeSandbox implements SandboxProvider {
  ensured: string[] = []
  removed: string[] = []
  execCalls: { projectId: string; command: string; options?: ExecOptions }[] = []
  /** 每次 exec 依次取一个脚本；脚本是 runner 会输出的 AgentEvent 列表 */
  scripts: object[][] = []
  /** 每输出一个事件之前等待的毫秒数，用来模拟“还在运行” */
  delayMs = 0
  ensureError: Error | undefined

  async ensure(projectId: string) {
    if (this.ensureError) throw this.ensureError
    this.ensured.push(projectId)
    return { id: `c-${projectId}`, projectId, status: 'running' as const }
  }

  async get(projectId: string) {
    return { id: `c-${projectId}`, projectId, status: 'running' as const }
  }

  async remove(projectId: string) {
    this.removed.push(projectId)
  }

  /** 文件操作用内存 Map 模拟，测试不必真的启动 Docker */
  private readonly fileStore = new Map<string, Map<string, string>>()

  private filesOf(projectId: string) {
    let files = this.fileStore.get(projectId)
    if (!files) {
      files = new Map()
      this.fileStore.set(projectId, files)
    }
    return files
  }

  async listFiles(projectId: string): Promise<WorkspaceFile[]> {
    return [...this.filesOf(projectId).entries()]
      .map(([path, content]) => ({ path, size: Buffer.byteLength(content, 'utf8') }))
      .sort((a, b) => a.path.localeCompare(b.path))
  }

  async readFile(projectId: string, filePath: string): Promise<WorkspaceFileContent> {
    const path = normalizeWorkspacePath(filePath)
    const content = this.filesOf(projectId).get(path)
    if (content === undefined) throw new Error('文件不存在')
    const size = Buffer.byteLength(content, 'utf8')
    const truncated = size > MAX_TEXT_BYTES
    const text = Buffer.from(content, 'utf8').subarray(0, MAX_TEXT_BYTES).toString('utf8')
    if (text.includes('\u0000') || (truncated ? text.replace(/\uFFFD$/, '') : text).includes('\uFFFD')) {
      throw new Error('二进制文件不支持在线编辑')
    }
    return { content: text, size, truncated }
  }

  async writeFile(projectId: string, filePath: string, content: string) {
    this.filesOf(projectId).set(normalizeWorkspacePath(filePath), content)
  }

  async deleteFile(projectId: string, filePath: string) {
    this.filesOf(projectId).delete(normalizeWorkspacePath(filePath))
  }

  /** 预览反代测试里可以注入一个假地址 */
  address: string | null = null

  async inspectAddress() {
    return this.address
  }

  async *exec(projectId: string, command: string, options?: ExecOptions): AsyncIterable<ExecChunk> {
    this.execCalls.push({ projectId, command, options })
    const script = this.scripts.shift() ?? [{ type: 'finish', reason: 'stop' }]
    for (const event of script) {
      if (this.delayMs) await new Promise((r) => setTimeout(r, this.delayMs))
      if (options?.signal?.aborted) {
        yield { type: 'exit', code: 143 }
        return
      }
      yield { type: 'stdout', data: JSON.stringify(event) + '\n' }
    }
    yield { type: 'exit', code: 0 }
  }

  /** 第 n 次 exec 时 runner 收到的输入 */
  input(n: number) {
    return JSON.parse(this.execCalls[n]!.options!.stdin!)
  }
}

export function chatDeps(db: Db, sandbox: SandboxProvider, auth?: AuthService): ChatDeps {
  return {
    db,
    sandbox,
    auth,
    gateway: { baseUrl: 'https://gateway.example', authToken: 'test-token' },
    model: 'test-model',
    sessionStore: createSessionStoreRepository(db),
    tokens: createSessionStoreTokens(TEST_TOKEN_SECRET),
    sandboxCallbackBaseUrl: 'http://host.docker.internal:4000',
    // 存档服务在 version.test.ts 里单独测；这里不拍，免得额外 exec 打乱脚本与调用序号
    captureSnapshot: async () => {},
  }
}

export const uuid = () => randomUUID()
