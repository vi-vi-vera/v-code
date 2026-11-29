import { randomUUID } from 'node:crypto'
import type { ChatDeps } from '../src/agent/chat.js'
import type { AuthService } from '../src/auth/service.js'
import type { Db } from '../src/db/client.js'
import type { ExecChunk, ExecOptions, SandboxProvider } from '../src/sandbox/types.js'
import { createSessionStoreRepository } from '../src/session-store/repository.js'
import { createSessionStoreTokens } from '../src/session-store/token.js'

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
