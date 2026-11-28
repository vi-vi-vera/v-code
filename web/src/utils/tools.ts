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

/** tool part 的字段在 UIMessage 联合类型里不统一，统一按普通对象读取 */
function fields(part: Part): Record<string, unknown> {
  return part as unknown as Record<string, unknown>
}

/** 工具参数；Claude SDK 用 file_path，源码前端用 filePath，这里补一个别名（对应源码 getToolInput） */
export function getToolInput(part: Part): Record<string, unknown> {
  const input = fields(part).input
  const result = input && typeof input === 'object' && !Array.isArray(input) ? { ...(input as Record<string, unknown>) } : {}
  if (typeof result.file_path === 'string' && result.filePath === undefined) result.filePath = result.file_path
  return result
}

export function getToolState(part: Part): string {
  const state = fields(part).state
  return typeof state === 'string' ? state : ''
}

export function getToolFilePath(part: Part): string {
  const input = getToolInput(part)
  for (const key of ['filePath', 'file_path', 'path']) {
    if (typeof input[key] === 'string') return input[key] as string
  }
  return ''
}

export function getToolCommand(part: Part): string {
  const input = getToolInput(part)
  const command = input.command ?? input.cmd
  return typeof command === 'string' ? command : ''
}

/** 工具输出：v-code 后端写的是字符串，源码是 [{text}] 数组，两种都兼容 */
export function getToolOutputText(part: Part): string {
  const output = fields(part).output
  if (typeof output === 'string') return output
  if (Array.isArray(output)) {
    return output
      .map((item) => (item && typeof item === 'object' && 'text' in item ? String((item as { text?: unknown }).text ?? '') : typeof item === 'string' ? item : ''))
      .filter(Boolean)
      .join('\n')
  }
  if (output == null) return ''
  try {
    return JSON.stringify(output)
  } catch {
    return String(output)
  }
}

export const FILE_TOOL_NAMES = ['Write', 'Edit', 'Replace', 'Delete', 'apply_patch_call'] as const
export const EXPLORATION_TOOLS = ['Read', 'Grep', 'Glob'] as const

export function isFileToolName(name: string): boolean {
  return (FILE_TOOL_NAMES as readonly string[]).includes(name)
}

export function isCommandToolName(name: string): boolean {
  return name === 'Bash' || name === 'exec_command'
}

export function isExplorationTool(part: Part): boolean {
  return isToolPart(part) && (EXPLORATION_TOOLS as readonly string[]).includes(getToolName(part))
}

export type ToolGroup = { startIndex: number; parts: Part[] }

/** 连续的 Read/Grep/Glob 合成一组（对应源码 groupConsecutiveExplorationTools） */
export function groupConsecutiveExplorationTools(parts: Part[]): ToolGroup[] {
  const groups: ToolGroup[] = []
  parts.forEach((part, index) => {
    if (!isExplorationTool(part)) return
    const last = groups[groups.length - 1]
    if (last && last.startIndex + last.parts.length === index) last.parts.push(part)
    else groups.push({ startIndex: index, parts: [part] })
  })
  return groups
}

/** 同一 toolCallId 的文件工具 part 归到一张卡片（对应源码 groupFileToolParts） */
export function groupFileToolParts(parts: Part[]): ToolGroup[] {
  const groups: ToolGroup[] = []
  parts.forEach((part, index) => {
    if (!isToolPart(part) || !isFileToolName(getToolName(part))) return
    const id = fields(part).toolCallId
    const last = groups[groups.length - 1]
    if (last && last.startIndex + last.parts.length === index && typeof id === 'string' && fields(last.parts[0]!).toolCallId === id) {
      last.parts.push(part)
    } else {
      groups.push({ startIndex: index, parts: [part] })
    }
  })
  return groups
}

export type DiffLine = { type: 'addition' | 'deletion'; text: string }

/** 从工具参数生成增删行：Write 全是新增，Edit/Replace 是旧内容删除 + 新内容新增 */
export function buildToolDiff(parts: Part[]) {
  const lines: DiffLine[] = []
  let isDeleted = false
  let isFailed = false
  const add = (text: string, type: DiffLine['type']) => {
    if (!text) return
    for (const line of text.replace(/\r?\n$/, '').split(/\r?\n/)) lines.push({ type, text: line })
  }
  for (const part of parts) {
    const name = getToolName(part)
    const state = getToolState(part)
    if (state === 'output-error' || state === 'input-error') isFailed = true
    if (name === 'Delete') isDeleted = true
    const input = getToolInput(part)
    if (name === 'Write') {
      if (typeof input.content === 'string') add(input.content, 'addition')
    } else if (name === 'Edit' || name === 'Replace') {
      const oldText = input.old_string ?? input.oldString
      const newText = input.new_string ?? input.newString
      if (typeof oldText === 'string') add(oldText, 'deletion')
      if (typeof newText === 'string') add(newText, 'addition')
    }
  }
  const last = parts[parts.length - 1]
  const state = last ? getToolState(last) : ''
  return {
    lines,
    additions: lines.filter((l) => l.type === 'addition').length,
    deletions: lines.filter((l) => l.type === 'deletion').length,
    isDeleted,
    isFailed,
    isRunning: state === 'input-streaming' || state === 'input-available',
    filePath: last ? getToolFilePath(last) : '',
  }
}

/** 整轮耗时显示（对应源码 utils/common/string.ts 的 formatDuration） */
export function formatDuration(ms: number): string {
  if (ms < 1000) return '1s'
  const seconds = ms / 1000
  if (seconds >= 60) return `${Math.floor(seconds / 60)}m${Math.floor(seconds % 60)}s`
  if (seconds < 10) return `${seconds.toFixed(0)}s`
  return `${Math.round(seconds)}s`
}
