import { MessageContent } from '@/components/ai-elements/message'
import type { ChatMessage } from '@/services/api/types'

/** 用户消息：把 text part 拼起来原样显示（保留换行，不渲染 markdown，与源码一致） */
export function UserMessage({ message }: { message: ChatMessage }) {
  const text = message.parts.flatMap((p) => (p.type === 'text' ? [p.text] : [])).join('\n')
  return (
    <MessageContent>
      <p className="break-words whitespace-pre-wrap">{text}</p>
    </MessageContent>
  )
}
