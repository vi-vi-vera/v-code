import { ArrowUp, Square } from 'lucide-react'
import { useRef, useState, type KeyboardEvent } from 'react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { ToolsPopover } from './ToolsPopover'

type ChatInputProps = {
  /** 返回 false 表示没发出去（例如建项目失败），保留输入框内容 */
  onSubmit: (text: string) => boolean | void | Promise<boolean | void>
  onStop?: () => void
  /** 有一轮在跑：发送按钮换成停止按钮 */
  isStreaming?: boolean
  placeholder?: string
  autoFocus?: boolean
  className?: string
}

/**
 * 输入框（对应源码 chat-input/ChatInput.tsx 的核心交互）：
 * - Enter 发送，Shift+Enter 换行
 * - 输入法组字中（拼音还没选字）按 Enter 不发送
 * - 运行中显示停止按钮（源码运行中可以排队发送，本项目没做排队，所以运行中不能发送）
 */
export function ChatInput({ onSubmit, onStop, isStreaming = false, placeholder = '描述你想做的东西…', autoFocus, className }: ChatInputProps) {
  const [value, setValue] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const isComposingRef = useRef(false)
  const hasText = value.trim().length > 0

  const submit = async () => {
    if (!hasText || submitting || isStreaming) return
    const text = value.trim()
    setSubmitting(true)
    setValue('')
    try {
      const ok = await onSubmit(text)
      if (ok === false) setValue(text)
    } finally {
      setSubmitting(false)
    }
  }

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key !== 'Enter' || e.shiftKey) return
    if (isComposingRef.current || e.nativeEvent.isComposing) return
    e.preventDefault()
    void submit()
  }

  return (
    <div className={cn('rounded-2xl border bg-background p-3 shadow-sm focus-within:border-ring', className)}>
      <textarea
        aria-label="输入消息"
        className="max-h-60 min-h-16 w-full resize-none bg-transparent text-sm outline-none placeholder:text-muted-foreground"
        value={value}
        placeholder={placeholder}
        autoFocus={autoFocus}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={handleKeyDown}
        onCompositionStart={() => (isComposingRef.current = true)}
        onCompositionEnd={() => (isComposingRef.current = false)}
      />
      <div className="flex items-center justify-between gap-2">
        <ToolsPopover />
        {isStreaming ? (
          <Button type="button" size="icon-sm" className="rounded-full" aria-label="停止" onClick={onStop}>
            <Square className="size-3 fill-current" />
          </Button>
        ) : (
          <Button
            type="button"
            size="icon-sm"
            className="rounded-full"
            aria-label="发送"
            disabled={!hasText || submitting}
            onClick={() => void submit()}
          >
            <ArrowUp />
          </Button>
        )}
      </div>
    </div>
  )
}
