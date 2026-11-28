import type { ChatMessage, Conversation } from '@/services/api/types'

/** 草稿线程占位 id（与源码 DRAFT_THREAD_ID 一致） */
export const DRAFT_THREAD_ID = 'new'

/**
 * 把后端返回的多轮对话展开成 useChat 需要的消息列表（对应源码 utils/tools.ts flattenConversationMessages）。
 * 后端存的 parts 就是 UIMessage parts，这里只补 id 和 metadata.conversationId，不做转换。
 */
export function flattenConversationMessages(conversations: Conversation[] | undefined): ChatMessage[] {
  return (conversations ?? []).flatMap((conversation) =>
    conversation.messages.map((m) => ({
      id: m.messageId || m.id,
      role: m.role,
      parts: m.parts,
      metadata: { ...m.metadata, conversationId: m.metadata?.conversationId ?? conversation.conversationId },
    })),
  )
}

type Part = ChatMessage['parts'][number]

/** 工具 part：type 为 tool-{工具名} 或 dynamic-tool（对应源码 isToolPart） */
export function isToolPart(part: Part): part is Extract<Part, { toolCallId: string }> {
  return part.type.startsWith('tool-') || part.type === 'dynamic-tool'
}

/** 取工具名，兼容 tool-X 和 dynamic-tool 两种写法（对应源码 getToolName） */
export function getToolName(part: Part): string {
  if (part.type === 'dynamic-tool' && 'toolName' in part) return part.toolName
  return part.type.replace(/^tool-/, '')
}
