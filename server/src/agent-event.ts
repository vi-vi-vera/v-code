/**
 * runner（沙箱里的 AI 进程）和 server 之间的通信协议。
 *
 * - server 通过 stdin 发给 runner 一行 JSON：AgentRunInput
 * - runner 通过 stdout 每行输出一个 JSON：AgentEvent
 *
 * 这个文件会被打包进 runner，所以只能放类型和纯函数，不能引用 server 的其他模块。
 */

/** 内置演示 MCP server 在沙箱里的位置。runner 启动时写入 /tmp，不污染 /workspace。 */
export const DEMO_MCP_PATH = '/tmp/vcode-mcp/demo.mjs'

export type AgentRunInput = {
  prompt: string
  model: string
  /**
   * 会话记录存储（对应源码 request.sessionStore）。runner 把它交给 SDK 的 sessionStore 选项，
   * SDK 运行中通过 HTTP 把会话记录写回后端、开始前从后端读回。
   */
  sessionStore?: { endpoint: string; token: string }
  /** 续接上一轮的 Claude sessionId（对应源码 agentSessionId → options.resume） */
  resumeSessionId?: string
  /** 没有 sessionId 但有记录时，接着最近一次会话（对应源码 continueSession → options.continue） */
  continueSession?: boolean
  /** 本轮勾选的 MCP 连接器：键是连接器名，值是 SDK 的 stdio 配置 */
  mcpServers?: Record<string, { command: string; args?: string[]; env?: Record<string, string> }>
  /** 本轮勾选的 Skill：runner 把正文写成 SKILL.md 后再启动 SDK */
  skills?: Array<{ name: string; content: string }>
}

export type AgentEvent =
  | { type: 'text-delta'; id: string; delta: string }
  | { type: 'reasoning-delta'; id: string; delta: string }
  | { type: 'tool-call'; toolCallId: string; toolName: string; input: unknown }
  | { type: 'tool-result'; toolCallId: string; output: string; isError: boolean }
  | { type: 'usage'; inputTokens: number; outputTokens: number; cacheReadTokens: number }
  /** 本轮 Claude 的 sessionId，后端保存为线程的续接指针，下一轮 resume 用 */
  | { type: 'session'; sessionId: string }
  | { type: 'finish'; reason: 'stop' | 'error' }
  | { type: 'error'; message: string }

export function parseAgentEventLine(line: string): AgentEvent | null {
  const trimmed = line.trim()
  if (!trimmed) return null
  try {
    const value = JSON.parse(trimmed)
    if (value && typeof value === 'object' && typeof value.type === 'string') return value as AgentEvent
  } catch {
    // 不是 JSON（例如第三方库直接打印到 stdout 的内容），忽略
  }
  return null
}
