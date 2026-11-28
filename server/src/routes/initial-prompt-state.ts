/**
 * 判断聊天页是否要自动发出首页输入的第一句话（对应源码 utils/initial-prompt-state.ts）。
 * 只有“刚建好、还没有任何线程”的项目才自动发送；其余情况一律不发，避免重复。
 * 源码里与旧版会话迁移相关的分支（legacy_thread）这里没有。
 */
export type InitialPromptReason =
  | 'new_empty_project'
  | 'missing_prompt'
  | 'explicit_thread'
  | 'draft_existing_project'
  | 'has_conversation'
  | 'active_thread'

export type InitialPromptState = { hasPrompt: boolean; autoSend: boolean; reason: InitialPromptReason }

export function buildInitialPromptState(input: {
  prompt: string | null
  /** 请求里显式指定了某个线程（不含 new） */
  explicitThread: boolean
  hasCurrentThread: boolean
  chatThreadCount: number
  conversationCount: number
}): InitialPromptState {
  const hasPrompt = Boolean(input.prompt?.trim())
  if (!hasPrompt) return { hasPrompt, autoSend: false, reason: 'missing_prompt' }
  if (input.explicitThread) return { hasPrompt, autoSend: false, reason: 'explicit_thread' }
  if (input.conversationCount > 0) return { hasPrompt, autoSend: false, reason: 'has_conversation' }
  if (input.hasCurrentThread) return { hasPrompt, autoSend: false, reason: 'active_thread' }
  if (input.chatThreadCount > 0) return { hasPrompt, autoSend: false, reason: 'draft_existing_project' }
  return { hasPrompt, autoSend: true, reason: 'new_empty_project' }
}
