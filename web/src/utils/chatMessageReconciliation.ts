import type { ChatMessage } from '@/services/api/types'

/**
 * 一轮结束后，用后端落库的消息替换流式过程中拼出来的消息（与源码 utils/chatMessageReconciliation.ts 一致）。
 * 两边角色顺序一致时保留本地 id（避免 React 重新挂载整条消息），内容和 metadata 以落库版本为准。
 */
export function reconcilePersistedMessages(local: ChatMessage[], persisted: ChatMessage[]): ChatMessage[] {
  const sameRoles = local.length === persisted.length && local.every((m, i) => m.role === persisted[i]!.role)
  if (!sameRoles) return persisted
  return persisted.map((p, i) => {
    const l = local[i]!
    return { ...p, id: l.id || p.id, metadata: { ...l.metadata, ...p.metadata } }
  })
}
