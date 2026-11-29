import { ArrowLeft, Clock, SquarePen } from 'lucide-react'
import { useState } from 'react'
import { Link, useSearchParams } from 'react-router'
import { UserMenu } from '@/components/UserMenu'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { cn } from '@/lib/utils'
import { useSessionStore } from '@/stores/sessionStore'
import { DRAFT_THREAD_ID } from '@/utils/tools'

/**
 * 聊天页顶栏（对应源码 pages/Chat/components/header/）：
 * 返回项目列表、项目名、历史线程（HistoryButton）、新对话（NewChatButton）。
 * 切换线程只改地址栏 ?threadId=，加载由 useAgent 负责。运行中禁止切换（与源码一致）。
 */
export function Header() {
  const session = useSessionStore((s) => s.currentSession)
  const isChatRunning = useSessionStore((s) => s.isChatRunning)

  return (
    <header className="flex h-12 shrink-0 items-center gap-2 border-b px-3">
      <Button asChild variant="ghost" size="icon-sm" aria-label="返回项目列表">
        <Link to="/projects">
          <ArrowLeft />
        </Link>
      </Button>
      <h1 className="min-w-0 flex-1 truncate text-sm font-medium">{session?.name ?? ''}</h1>
      <HistoryButton disabled={isChatRunning} />
      <NewChatButton disabled={isChatRunning} />
      <UserMenu />
    </header>
  )
}

function useSelectThread() {
  const [, setSearchParams] = useSearchParams()
  return (threadId: string) =>
    setSearchParams((prev) => {
      prev.set('threadId', threadId)
      return prev
    })
}

function NewChatButton({ disabled }: { disabled: boolean }) {
  const selectThread = useSelectThread()
  return (
    <Button variant="ghost" size="sm" disabled={disabled} onClick={() => selectThread(DRAFT_THREAD_ID)}>
      <SquarePen />
      新对话
    </Button>
  )
}

function HistoryButton({ disabled }: { disabled: boolean }) {
  const [open, setOpen] = useState(false)
  const session = useSessionStore((s) => s.currentSession)
  const selectThread = useSelectThread()
  const currentThreadId = session?.currentThread?.threadId ?? null
  const threads = session?.chatThreads ?? []

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="ghost" size="sm" disabled={disabled}>
          <Clock />
          历史
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-72 p-1">
        {threads.length === 0 ? (
          <p className="px-2 py-3 text-center text-sm text-muted-foreground">还没有历史对话</p>
        ) : (
          <ul className="max-h-80 overflow-y-auto">
            {threads.map((thread) => (
              <li key={thread.threadId}>
                <button
                  type="button"
                  className={cn(
                    'w-full truncate rounded-sm px-2 py-1.5 text-left text-sm hover:bg-accent',
                    thread.threadId === currentThreadId && 'bg-accent font-medium',
                  )}
                  onClick={() => {
                    setOpen(false)
                    selectThread(thread.threadId)
                  }}
                >
                  {thread.title}
                </button>
              </li>
            ))}
          </ul>
        )}
      </PopoverContent>
    </Popover>
  )
}
