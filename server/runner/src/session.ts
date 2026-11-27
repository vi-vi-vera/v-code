import type { Options, SessionKey, SessionStore, SessionStoreEntry } from '@anthropic-ai/claude-agent-sdk'
import type { AgentRunInput } from '../../src/agent-event.js'

/**
 * 实现 Claude Agent SDK 的 SessionStore 接口，把会话记录存到后端（对应源码 HttpClaudeSessionStore）。
 *
 * Claude Code 默认把会话记录写成沙箱里的文件，沙箱一销毁 AI 就“失忆”。
 * 把这个对象传给 query() 的 sessionStore 选项后，SDK 会：
 * - 开始前调用 load()，从后端取回历史记录，再 resume
 * - 运行中约每 100ms 调用一次 append()，把新增的记录批量写回后端
 *
 * 每个请求都带上后端签发的 token；token 决定能读写哪个线程，runner 改不了。
 */

export const SESSION_STORE_TOKEN_HEADER = 'x-vcode-session-store-token'

type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body: string }) => Promise<{
  ok: boolean
  status: number
  text(): Promise<string>
}>

export class HttpClaudeSessionStore implements SessionStore {
  private readonly endpoint: string

  constructor(
    config: { endpoint: string; token: string },
    private readonly fetchImpl: FetchLike = fetch,
  ) {
    if (!config?.endpoint || !config?.token) throw new Error('Invalid HttpClaudeSessionStore config')
    this.endpoint = config.endpoint.replace(/\/$/, '')
    this.token = config.token
  }

  private readonly token: string

  private async request<T>(action: string, payload: unknown): Promise<T> {
    const response = await this.fetchImpl(`${this.endpoint}/${action}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', [SESSION_STORE_TOKEN_HEADER]: this.token },
      body: JSON.stringify(payload ?? {}),
    })
    const text = await response.text()
    let data: Record<string, unknown> = {}
    if (text) {
      try {
        data = JSON.parse(text)
      } catch {
        data = { raw: text }
      }
    }
    if (!response.ok) {
      const error = data.error as { message?: string } | undefined
      const message = typeof data.message === 'string' ? data.message : error?.message ?? (text || `HTTP ${response.status}`)
      // 抛出后由 SDK 负责重试（append 失败会重试 3 次）
      throw new Error(`Claude SessionStore ${action} failed: ${message}`)
    }
    return data as T
  }

  async append(key: SessionKey, entries: SessionStoreEntry[]): Promise<void> {
    if (!Array.isArray(entries) || entries.length === 0) return
    await this.request('append', { key, entries })
  }

  async load(key: SessionKey): Promise<SessionStoreEntry[] | null> {
    const data = await this.request<{ entries?: SessionStoreEntry[] | null }>('load', { key })
    return data.entries ?? null
  }

  async listSubkeys(key: { projectKey: string; sessionId: string }): Promise<string[]> {
    const data = await this.request<{ subkeys?: string[] }>('list-subkeys', { key })
    return data.subkeys ?? []
  }

  async listSessions(projectKey: string): Promise<Array<{ sessionId: string; mtime: number }>> {
    const data = await this.request<{ sessions?: Array<{ sessionId: string; mtime: number }> }>('list-sessions', { projectKey })
    return data.sessions ?? []
  }

  async delete(key: SessionKey): Promise<void> {
    await this.request('delete', { key })
  }
}

/** 把输入翻译成 SDK 的续接参数（与源码 runner 一致：resume 与 continue 二选一） */
export function buildSessionOptions(input: AgentRunInput): Pick<Options, 'sessionStore' | 'resume' | 'continue'> {
  const options: Pick<Options, 'sessionStore' | 'resume' | 'continue'> = {}
  if (input.sessionStore) options.sessionStore = new HttpClaudeSessionStore(input.sessionStore)
  if (input.resumeSessionId) options.resume = input.resumeSessionId
  else if (input.continueSession) options.continue = true
  return options
}
