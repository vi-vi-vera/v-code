import { and, asc, eq, inArray, ne } from 'drizzle-orm'
import type { Db } from '../db/client.js'
import { conversations, messages } from '../db/schema.js'

/**
 * 每轮开始前决定 AI 怎么“接上”之前的对话（逻辑与源码 claude-context.service 一致）：
 *
 * | 线程有续接指针 | 数据库有主会话记录 | 结果 |
 * |---|---|---|
 * | 有 | 有 | claude_resume：按 sessionId 续接 |
 * | 无 | 有 | claude_continue：接着最近一次会话 |
 * | - | 无，但线程里有过对话 | thread_history：把历史消息拼进 prompt |
 * | - | 无，且是第一轮 | fresh：直接开始 |
 *
 * 有指针却没有记录时（例如记录被清理），指针已经没用，需要清掉。
 */

export type ContextSource = 'fresh' | 'claude_resume' | 'claude_continue' | 'thread_history'

export type ContextDecision = {
  source: ContextSource
  resumeSessionId?: string
  continueSession?: boolean
  /** 指针失效，需要清掉 threads.provider_thread_id */
  clearPointer: boolean
}

export function resolveContext(params: {
  providerThreadId: string | null
  hasMainTranscript: boolean
  hasPreviousConversation: boolean
}): ContextDecision {
  const { providerThreadId, hasMainTranscript, hasPreviousConversation } = params
  if (hasMainTranscript && providerThreadId) {
    return { source: 'claude_resume', resumeSessionId: providerThreadId, clearPointer: false }
  }
  if (hasMainTranscript) return { source: 'claude_continue', continueSession: true, clearPointer: false }
  return { source: hasPreviousConversation ? 'thread_history' : 'fresh', clearPointer: !!providerThreadId }
}

/**
 * resume/continue 刚开始就失败、还没输出任何内容时，判断是不是“会话记录有问题”导致的。
 * 是的话降级成 thread_history 重试一次。正则与源码 looksLikeClaudeSessionContextError 一致，
 * 另外把会话记录接口请求失败也算进去（源码 session_store_request_failed）。
 */
export function isResumeInitializationFailure(errorText: string, emittedMeaningfulOutput: boolean) {
  if (emittedMeaningfulOutput) return false
  return /resume|continue|session.+not found|no session found|failed to.+resume|failed to.+continue|cannot.+resume|cannot.+continue|transcript|jsonl|history file|conversation.+not found|no conversation found|no such file.+\.claude|sessionstore/i.test(
    errorText,
  )
}

// ---------- 历史消息拼进 prompt（对应源码 claude-chat-history + buildClaudePromptWithHistory） ----------

export const HISTORY_MAX_USER_TURNS = 20
export const HISTORY_MAX_CHARS = 60_000

type HistoryMessage = { role: string; parts: unknown[] }

function safeJson(value: unknown) {
  try {
    return JSON.stringify(value)
  } catch {
    return String(value)
  }
}

/** 一个 part 转成给模型看的文字。思考内容不放进历史。 */
function stringifyPart(part: unknown): string {
  if (!part || typeof part !== 'object') return String(part ?? '')
  const p = part as Record<string, unknown>
  if (p.type === 'text') return String(p.text ?? '')
  if (p.type === 'reasoning' || p.type === 'step-start') return ''
  if (typeof p.type === 'string' && p.type.startsWith('tool-')) {
    const name = String(p.toolName ?? p.type.slice('tool-'.length))
    const lines: string[] = []
    if (p.input !== undefined) lines.push(`[Tool Call] ${name}(${safeJson(p.input)})`)
    if (p.output !== undefined) lines.push(`[Tool Result] ${name} => ${safeJson(p.output)}`)
    if (lines.length > 0) return lines.join('\n')
  }
  return safeJson(part)
}

function messageBody(message: HistoryMessage) {
  return message.parts.map(stringifyPart).filter((s) => s.trim()).join('\n')
}

function estimateChars(list: HistoryMessage[]) {
  return list.reduce((sum, m) => sum + m.role.length + 4 + messageBody(m).length, Math.max(0, list.length - 1) * 2)
}

/** 按“用户发言”分轮，只保留最近 maxUserTurns 轮，再从最早的一轮开始删，直到不超过 maxChars */
export function trimHistory(list: HistoryMessage[], maxUserTurns = HISTORY_MAX_USER_TURNS, maxChars = HISTORY_MAX_CHARS) {
  const turns: HistoryMessage[][] = []
  for (const m of list) {
    if (m.role === 'user') turns.push([m])
    else turns.at(-1)?.push(m)
  }
  let selected = turns.slice(-maxUserTurns)
  while (selected.length > 1 && estimateChars(selected.flat()) > maxChars) selected = selected.slice(1)
  return selected.flat()
}

export function buildPromptWithHistory(history: HistoryMessage[], currentPrompt: string) {
  const transcript = history
    .map((m) => {
      const body = messageBody(m).trim()
      return body ? `[${m.role.toUpperCase()}]\n${body}` : ''
    })
    .filter(Boolean)
    .join('\n\n')
  if (!transcript) return currentPrompt
  return ['<conversation_history>', transcript, '</conversation_history>', '', '<current_user_request>', currentPrompt, '</current_user_request>']
    .filter((line) => line.length > 0)
    .join('\n')
}

/** 读取线程里已完成的历史对话（不含本轮），按时间顺序返回消息并裁剪 */
export async function loadThreadHistory(db: Db, threadId: string, currentConversationId: string) {
  const convs = await db
    .select({ id: conversations.id })
    .from(conversations)
    .where(and(eq(conversations.threadId, threadId), eq(conversations.status, 'completed'), ne(conversations.id, currentConversationId)))
    .orderBy(asc(conversations.createdAt))
  if (convs.length === 0) return []
  const rows = await db
    .select({ conversationId: messages.conversationId, role: messages.role, parts: messages.parts })
    .from(messages)
    .where(inArray(messages.conversationId, convs.map((c) => c.id)))
    .orderBy(asc(messages.seq))
  const order = new Map(convs.map((c, i) => [c.id, i]))
  rows.sort((a, b) => order.get(a.conversationId)! - order.get(b.conversationId)!)
  return trimHistory(rows.map((r) => ({ role: r.role, parts: r.parts as unknown[] })))
}
