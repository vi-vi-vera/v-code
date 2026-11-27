/**
 * runner（沙箱里的 AI 进程）和 server 之间的通信协议。
 *
 * - server 通过 stdin 发给 runner 一行 JSON：AgentRunInput
 * - runner 通过 stdout 每行输出一个 JSON：AgentEvent
 *
 * 这个文件会被打包进 runner，所以只能放类型和纯函数，不能引用 server 的其他模块。
 */

export type AgentRunInput = {
  prompt: string
  model: string
  /** 上一轮的续接状态；首次对话不传。由 runner 产出、server 原样保存，server 不解析其内容。 */
  resumeState?: unknown
}

export type AgentEvent =
  | { type: 'text-delta'; id: string; delta: string }
  | { type: 'reasoning-delta'; id: string; delta: string }
  | { type: 'tool-call'; toolCallId: string; toolName: string; input: unknown }
  | { type: 'tool-result'; toolCallId: string; output: string; isError: boolean }
  | { type: 'usage'; inputTokens: number; outputTokens: number; cacheReadTokens: number }
  | { type: 'resume-state'; state: unknown }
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
