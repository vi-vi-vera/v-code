import { Brain, ChevronDown } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Collapsible as CollapsiblePrimitive } from 'radix-ui'
import { cn } from '@/lib/utils'
import { MessageResponse } from './message'
import { Shimmer } from './shimmer'

/** 流式结束后多久自动收起思考内容（与源码 AUTO_CLOSE_DELAY 一致） */
const AUTO_CLOSE_DELAY = 1000

/**
 * 思考过程折叠块（对应源码 ai-elements/reasoning.tsx + ThinkingBlock.tsx，这里合成一个组件）。
 *
 * 时长是纯前端计时：从第一次进入 streaming 开始，到结束为止。后端没有保存思考时长，
 * 所以刷新后只显示「已思考」（源码显示 "Thought for a few seconds"）。
 */
export function Reasoning({
  text,
  isStreaming = false,
  className,
}: {
  text: string
  isStreaming?: boolean
  className?: string
}) {
  const [isOpen, setIsOpen] = useState(true)
  const [durationSeconds, setDurationSeconds] = useState<number | undefined>()
  const startTime = useRef<number | null>(null)
  const hasAutoClosed = useRef(false)

  useEffect(() => {
    if (isStreaming) {
      if (startTime.current === null) startTime.current = Date.now()
    } else if (startTime.current !== null) {
      setDurationSeconds(Math.max(1, Math.ceil((Date.now() - startTime.current) / 1000)))
      startTime.current = null
    }
  }, [isStreaming])

  useEffect(() => {
    if (isStreaming || !isOpen || hasAutoClosed.current) return
    const timer = setTimeout(() => {
      setIsOpen(false)
      hasAutoClosed.current = true
    }, AUTO_CLOSE_DELAY)
    return () => clearTimeout(timer)
  }, [isStreaming, isOpen])

  const label = isStreaming ? (
    <Shimmer duration={1}>思考中…</Shimmer>
  ) : durationSeconds !== undefined ? (
    <span>已思考 {durationSeconds} 秒</span>
  ) : (
    <span>已思考</span>
  )

  return (
    <CollapsiblePrimitive.Root open={isOpen} onOpenChange={setIsOpen} className={cn('not-prose', className)}>
      <CollapsiblePrimitive.Trigger asChild>
        <button
          type="button"
          className="flex w-fit items-center gap-1.5 py-0.5 text-sm text-muted-foreground transition-colors hover:text-foreground/70"
        >
          <Brain className="size-4" />
          {label}
          <ChevronDown className={cn('size-4 transition-transform', isOpen && 'rotate-180')} />
        </button>
      </CollapsiblePrimitive.Trigger>
      <CollapsiblePrimitive.Content className="mt-1 max-h-[200px] overflow-auto pl-4 text-sm leading-relaxed text-muted-foreground">
        <MessageResponse>{text}</MessageResponse>
      </CollapsiblePrimitive.Content>
    </CollapsiblePrimitive.Root>
  )
}
