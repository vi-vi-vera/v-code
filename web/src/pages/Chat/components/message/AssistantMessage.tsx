import { Clock } from 'lucide-react'
import type { ReactNode } from 'react'
import { MessageContent, MessageResponse } from '@/components/ai-elements/message'
import { Reasoning } from '@/components/ai-elements/reasoning'
import type { ChatMessage } from '@/services/api/types'
import {
  formatDuration,
  getToolName,
  groupConsecutiveExplorationTools,
  groupFileToolParts,
  isCommandToolName,
  isExplorationTool,
  isFileToolName,
  isToolPart,
} from '@/utils/tools'
import { BashToolCard, ExplorationGroup, FileChangeCard, GenericToolCall, TodoResponse } from './tool-parts/ToolCards'

type Part = ChatMessage['parts'][number]

/**
 * 助手消息：按 parts 顺序分发渲染（对应源码 AssistantMessage.tsx）。
 * - text → Markdown；reasoning → 可折叠思考块
 * - 文件工具按 toolCallId 聚合、Read/Grep/Glob 连续调用合并，Bash / TodoWrite / 其余工具有各自的展示
 * - 一轮结束后在消息末尾显示整轮耗时（源码挂在 CheckpointCard 上，v-code 还没有版本功能）
 */
export function AssistantMessage({ message, durationMs }: { message: ChatMessage; durationMs?: number }) {
  const parts = message.parts
  const fileGroups = new Map(groupFileToolParts(parts).map((group) => [group.startIndex, group.parts]))
  const explorationGroups = new Map(groupConsecutiveExplorationTools(parts).map((group) => [group.startIndex, group.parts]))

  const nodes: ReactNode[] = []
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]!
    const key = `part-${i}`

    const fileGroup = fileGroups.get(i)
    if (fileGroup) {
      nodes.push(<FileChangeCard key={key} parts={fileGroup} />)
      i += fileGroup.length - 1
      continue
    }

    const exploration = explorationGroups.get(i)
    if (exploration) {
      nodes.push(<ExplorationGroup key={key} parts={exploration} />)
      i += exploration.length - 1
      continue
    }

    if (part.type === 'text') {
      nodes.push(<MessageResponse key={key}>{part.text}</MessageResponse>)
      continue
    }

    if (part.type === 'reasoning') {
      nodes.push(<Reasoning key={key} text={part.text} isStreaming={part.state === 'streaming'} />)
      continue
    }

    if (isToolPart(part)) {
      const name = getToolName(part)
      if (isCommandToolName(name)) nodes.push(<BashToolCard key={key} part={part} />)
      else if (name === 'TodoWrite') nodes.push(<TodoResponse key={key} part={part} />)
      else if (!isFileToolName(name) && !isExplorationTool(part)) nodes.push(<GenericToolCall key={key} part={part} />)
    }
  }

  return (
    <MessageContent>
      {nodes}
      {durationMs !== undefined && durationMs > 0 && (
        <div className="flex items-center gap-1 text-xs text-muted-foreground/70">
          <Clock className="size-3" />
          <span aria-label="本轮耗时">{formatDuration(durationMs)}</span>
        </div>
      )}
    </MessageContent>
  )
}
