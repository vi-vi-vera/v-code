import type { UIMessage } from 'ai'
import { memo, type ComponentProps, type HTMLAttributes } from 'react'
import { Streamdown } from 'streamdown'
import { cn } from '@/lib/utils'

/** 一条消息的外框：用户消息靠右、助手消息靠左（与源码 ai-elements/message.tsx 一致） */
export const Message = ({ className, from, ...props }: HTMLAttributes<HTMLDivElement> & { from: UIMessage['role'] }) => (
  <div
    className={cn(
      'group flex w-full min-w-0 flex-col gap-2',
      from === 'user' ? 'is-user ml-auto max-w-[80%] items-end' : 'is-assistant',
      className,
    )}
    {...props}
  />
)

export const MessageContent = ({ children, className, ...props }: HTMLAttributes<HTMLDivElement>) => (
  <div
    className={cn(
      'flex w-fit min-w-0 max-w-full flex-col gap-2 overflow-hidden text-sm',
      'group-[.is-user]:rounded-lg group-[.is-user]:bg-black/6 group-[.is-user]:px-4 group-[.is-user]:py-3',
      'group-[.is-assistant]:w-full',
      className,
    )}
    {...props}
  >
    {children}
  </div>
)

/**
 * Markdown 渲染（与源码一样用 streamdown：专为流式输出设计，能正确处理“写到一半”的代码块、表格等）。
 * 只在文本变化时重新渲染。
 */
export const MessageResponse = memo(
  ({ className, ...props }: ComponentProps<typeof Streamdown>) => (
    <Streamdown className={cn('size-full space-y-2 [&>*:first-child]:mt-0 [&>*:last-child]:mb-0', className)} {...props} />
  ),
  (prev, next) => prev.children === next.children,
)
MessageResponse.displayName = 'MessageResponse'
