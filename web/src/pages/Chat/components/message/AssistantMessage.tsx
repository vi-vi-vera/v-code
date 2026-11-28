import { Brain, CircleAlert, CircleCheck, LoaderCircle, Wrench } from 'lucide-react'
import { MessageContent, MessageResponse } from '@/components/ai-elements/message'
import type { ChatMessage } from '@/services/api/types'
import { getToolName, isToolPart } from '@/utils/tools'

type Part = ChatMessage['parts'][number]

/**
 * 助手消息：按 parts 顺序逐个渲染（对应源码 AssistantMessage.tsx 的 parts.map 分发）。
 * 本步只完整渲染 text；思考（reasoning）和工具调用先各显示一行占位，第 6c 步换成卡片。
 * step-start、data-* 等不渲染（源码同样返回 null）。
 */
export function AssistantMessage({ message }: { message: ChatMessage }) {
  return (
    <MessageContent>
      {message.parts.map((part, index) => (
        <PartView key={'toolCallId' in part ? part.toolCallId : `${message.id}-${index}`} part={part} />
      ))}
    </MessageContent>
  )
}

function PartView({ part }: { part: Part }) {
  if (part.type === 'text') return <MessageResponse>{part.text}</MessageResponse>

  if (part.type === 'reasoning') {
    return (
      <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <Brain className="size-3.5" />
        {part.state === 'streaming' ? '思考中…' : '已思考'}
      </div>
    )
  }

  if (isToolPart(part)) {
    const failed = part.state === 'output-error'
    const done = part.state === 'output-available'
    return (
      <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <Wrench className="size-3.5" />
        <span>调用工具 {getToolName(part)}</span>
        {failed ? (
          <CircleAlert className="size-3.5 text-destructive" aria-label="失败" />
        ) : done ? (
          <CircleCheck className="size-3.5 text-emerald-600" aria-label="完成" />
        ) : (
          <LoaderCircle className="size-3.5 animate-spin" aria-label="运行中" />
        )}
      </div>
    )
  }

  return null
}
