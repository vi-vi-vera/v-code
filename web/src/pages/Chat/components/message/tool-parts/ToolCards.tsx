import {
  ChevronRight,
  Circle,
  CircleAlert,
  CircleCheck,
  FileCode,
  FileSearch,
  FolderSearch,
  LoaderCircle,
  Search,
  SquareTerminal,
  Wrench,
} from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { Collapsible as CollapsiblePrimitive } from 'radix-ui'
import type { ChatMessage } from '@/services/api/types'
import { cn } from '@/lib/utils'
import {
  buildToolDiff,
  getToolCommand,
  getToolInput,
  getToolName,
  getToolOutputText,
  getToolState,
} from '@/utils/tools'

/** 源码拆成 BashToolCard / FileChangeCard / ExplorationGroup / TodoResponse / ToolCall 五个文件，这里合成一个 */
type Part = ChatMessage['parts'][number]

/** 可折叠卡片外壳：头部一行摘要，展开后是命令输出或代码增删行 */
function ToolCard({
  icon,
  label,
  badge,
  running,
  children,
}: {
  icon: ReactNode
  label: string
  badge?: ReactNode
  running?: boolean
  children: ReactNode
}) {
  const [open, setOpen] = useState(false)
  return (
    <CollapsiblePrimitive.Root open={open} onOpenChange={setOpen} className="mt-1 overflow-hidden rounded-lg border border-border bg-card">
      <CollapsiblePrimitive.Trigger asChild>
        <button
          type="button"
          className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm text-muted-foreground transition-colors hover:text-foreground/80"
        >
          {icon}
          <span className="min-w-0 flex-1 truncate">{label}</span>
          {badge}
          {running && <LoaderCircle className="size-3 shrink-0 animate-spin" aria-label="运行中" />}
          <ChevronRight className={cn('size-3 shrink-0 transition-transform', open && 'rotate-90')} />
        </button>
      </CollapsiblePrimitive.Trigger>
      <CollapsiblePrimitive.Content className="max-h-[320px] overflow-auto border-t border-border bg-muted/30">
        {children}
      </CollapsiblePrimitive.Content>
    </CollapsiblePrimitive.Root>
  )
}

/** Bash / exec_command：显示描述 + 命令，展开看输出 */
export function BashToolCard({ part }: { part: Part }) {
  const input = getToolInput(part)
  const command = getToolCommand(part)
  const description = typeof input.description === 'string' ? input.description : ''
  const state = getToolState(part)
  const running = state === 'input-streaming' || state === 'input-available'
  const output = getToolOutputText(part)
  const shortCommand = command.length > 60 ? `${command.slice(0, 60)}...` : command
  const label = description ? `${description} ${shortCommand}` : shortCommand || '执行命令'

  return (
    <ToolCard icon={<SquareTerminal className="size-3.5 shrink-0" />} label={label} running={running}>
      {command && (
        <div className="px-3 py-2 font-mono text-sm">
          <span className="select-none text-muted-foreground">$ </span>
          <span className="font-semibold text-foreground/90">{command}</span>
        </div>
      )}
      {output && (
        <pre className="whitespace-pre-wrap break-all px-3 pb-2 font-mono text-sm leading-relaxed text-muted-foreground">{output}</pre>
      )}
      {running && !output && <div className="px-3 pb-2 text-sm italic text-muted-foreground">运行中…</div>}
      {!running && !output && <div className="px-3 pb-2 text-sm text-muted-foreground">没有输出</div>}
    </ToolCard>
  )
}

/** Write / Edit / Replace / Delete：按文件路径聚合，显示增删行数和 diff */
export function FileChangeCard({ parts }: { parts: Part[] }) {
  const diff = buildToolDiff(parts)
  const displayPath = diff.filePath.replace(/^\/workspace\//, '').replace(/^\//, '')
  const fileName = displayPath.split('/').pop() || '文件变更'
  const badge = diff.isDeleted ? (
    <span className="shrink-0 text-sm font-medium text-red-500">deleted</span>
  ) : diff.isFailed ? (
    <span className="shrink-0 text-sm font-medium text-red-500">failed</span>
  ) : diff.additions + diff.deletions > 0 ? (
    <span className="flex shrink-0 items-center gap-1.5 text-sm tabular-nums">
      {diff.additions > 0 && <span className="font-medium text-emerald-600 dark:text-emerald-400">+{diff.additions}</span>}
      {diff.deletions > 0 && <span className="font-medium text-red-500">-{diff.deletions}</span>}
    </span>
  ) : undefined

  const content = diff.lines.length > 0 ? (
    diff.lines.map((line, index) => (
      <div
        key={index}
        className={cn(
          'flex whitespace-pre-wrap break-all px-3 font-mono text-sm',
          line.type === 'addition' ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300' : 'bg-red-500/10 text-red-700 dark:text-red-300',
        )}
      >
        <span className="mr-2 w-4 shrink-0 select-none text-right opacity-60">{line.type === 'addition' ? '+' : '-'}</span>
        <span className="min-w-0 break-all">{line.text}</span>
      </div>
    ))
  ) : (
    <div className="px-3 py-2 text-sm text-muted-foreground">{diff.isDeleted ? '删除文件' : diff.isRunning ? '写入中…' : '没有内容'}</div>
  )

  return (
    <ToolCard icon={<FileCode className="size-3.5 shrink-0" />} label={fileName} badge={badge} running={diff.isRunning}>
      <div className="min-w-0" title={displayPath}>{content}</div>
    </ToolCard>
  )
}

function explorationLine(part: Part): { icon: ReactNode; text: string } | null {
  const name = getToolName(part)
  const input = getToolInput(part)
  switch (name) {
    case 'Read': {
      const file = typeof input.filePath === 'string' ? input.filePath.split('/').pop() : ''
      const offset = input.offset
      const limit = input.limit
      let range = ''
      if (typeof offset === 'number' && typeof limit === 'number') range = ` L${offset}-${offset + limit}`
      else if (typeof offset === 'number') range = ` L${offset}+`
      else if (typeof limit === 'number') range = ` L1-${limit}`
      return { icon: <FileSearch className="size-3 shrink-0" />, text: `读取 ${file}${range}` }
    }
    case 'Grep': {
      const pattern = typeof input.pattern === 'string' ? input.pattern : ''
      return { icon: <Search className="size-3 shrink-0" />, text: `搜索 '${pattern.length > 40 ? `${pattern.slice(0, 40)}...` : pattern}'` }
    }
    case 'Glob': {
      const pattern = typeof input.pattern === 'string' ? input.pattern : ''
      return { icon: <FolderSearch className="size-3 shrink-0" />, text: `查找 ${pattern}` }
    }
    default:
      return null
  }
}

/** 连续的 Read / Grep / Glob 合成一行；多条时可展开看明细 */
export function ExplorationGroup({ parts }: { parts: Part[] }) {
  const lines = parts.map(explorationLine).filter((line): line is { icon: ReactNode; text: string } => line !== null)
  const first = lines[0]
  if (!first) return null
  if (lines.length === 1) {
    return (
      <div className="flex items-center gap-1.5 py-0.5 text-sm text-muted-foreground">
        {first.icon}
        <span>{first.text}</span>
      </div>
    )
  }

  const names = parts.map(getToolName)
  const summary = [
    names.filter((n) => n === 'Read').length && `${names.filter((n) => n === 'Read').length} 个文件`,
    names.filter((n) => n === 'Grep').length && `${names.filter((n) => n === 'Grep').length} 次搜索`,
    names.filter((n) => n === 'Glob').length && `${names.filter((n) => n === 'Glob').length} 次查找`,
  ].filter(Boolean).join('、')

  return (
    <ToolCard icon={<FolderSearch className="size-3.5 shrink-0" />} label={`已浏览 ${summary || `${lines.length} 项`}`}>
      <div className="flex flex-col gap-0.5 py-1">
        {lines.map((line, index) => (
          <div key={index} className="flex items-center gap-1.5 py-0.5 text-sm text-muted-foreground">
            {line.icon}
            <span>{line.text}</span>
          </div>
        ))}
      </div>
    </ToolCard>
  )
}

/** TodoWrite：显示模型列的任务清单及状态 */
export function TodoResponse({ part }: { part: Part }) {
  const todos = getToolInput(part).todos
  if (!Array.isArray(todos) || todos.length === 0) return null
  return (
    <div className="flex flex-col gap-1 rounded-lg border border-border bg-card px-3 py-2 text-sm">
      {todos.map((raw, index) => {
        const todo = raw as { status?: string; content?: string; activeForm?: string }
        const text = todo.activeForm || todo.content || ''
        const icon =
          todo.status === 'completed' ? (
            <CircleCheck className="size-3.5 shrink-0 text-emerald-600" />
          ) : todo.status === 'in_progress' ? (
            <LoaderCircle className="size-3.5 shrink-0 animate-spin" />
          ) : (
            <Circle className="size-3.5 shrink-0 text-muted-foreground" />
          )
        return (
          <div key={index} className="flex items-center gap-2 text-muted-foreground">
            {icon}
            <span className={cn(todo.status === 'completed' && 'line-through opacity-70')}>{text}</span>
          </div>
        )
      })}
    </div>
  )
}

/** 其余工具：一行摘要 + 运行状态 */
export function GenericToolCall({ part }: { part: Part }) {
  const state = getToolState(part)
  return (
    <div className="flex items-center gap-1.5 py-0.5 text-sm text-muted-foreground">
      <Wrench className="size-3.5 shrink-0" />
      <span>调用工具 {getToolName(part)}</span>
      {state === 'output-error' ? (
        <CircleAlert className="size-3.5 text-destructive" aria-label="失败" />
      ) : state === 'output-available' ? (
        <CircleCheck className="size-3.5 text-emerald-600" aria-label="完成" />
      ) : (
        <LoaderCircle className="size-3.5 animate-spin" aria-label="运行中" />
      )}
    </div>
  )
}
