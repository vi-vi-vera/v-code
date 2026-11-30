import { ArrowDownIcon } from 'lucide-react'
import { forwardRef, useImperativeHandle, useRef, type ComponentProps } from 'react'
import { StickToBottom, useStickToBottomContext, type StickToBottomContext } from 'use-stick-to-bottom'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

/**
 * 消息列表容器（与源码 ai-elements/conversation.tsx 一致）。
 * use-stick-to-bottom：内容增长时自动贴底；用户往上翻后不再强制滚动，并显示“回到底部”按钮。
 */
export interface ConversationHandle {
  scrollToBottom: (animation?: 'instant' | 'smooth') => void
}

export type ConversationProps = Omit<ComponentProps<typeof StickToBottom>, 'contextRef'>

export const Conversation = forwardRef<ConversationHandle, ConversationProps>(({ className, ...props }, ref) => {
  const contextRef = useRef<StickToBottomContext | null>(null)
  useImperativeHandle(
    ref,
    () => ({
      scrollToBottom: (animation) => {
        void contextRef.current?.scrollToBottom(animation === 'smooth' ? undefined : animation)
      },
    }),
    [],
  )
  return (
    <StickToBottom
      className={cn('relative min-w-0 flex-1 overflow-x-hidden overflow-y-hidden', className)}
      initial="smooth"
      resize="instant"
      role="log"
      contextRef={contextRef}
      {...props}
    />
  )
})
Conversation.displayName = 'Conversation'

export const ConversationContent = ({ className, ...props }: ComponentProps<typeof StickToBottom.Content>) => (
  <StickToBottom.Content className={cn('flex min-w-0 flex-col gap-4 p-4', className)} {...props} />
)

export const ConversationScrollButton = ({ className, ...props }: ComponentProps<typeof Button>) => {
  const { isAtBottom, scrollToBottom } = useStickToBottomContext()
  if (isAtBottom) return null
  return (
    <Button
      className={cn('absolute bottom-4 left-1/2 -translate-x-1/2 rounded-full shadow-md', className)}
      onClick={() => void scrollToBottom()}
      size="icon"
      type="button"
      variant="outline"
      aria-label="回到底部"
      {...props}
    >
      <ArrowDownIcon className="size-4" />
    </Button>
  )
}
