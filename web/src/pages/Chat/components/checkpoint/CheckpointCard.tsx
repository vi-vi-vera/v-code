import { CheckCheck, Clock, FileDiff, TriangleAlert, Undo2 } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { sessionAPI } from '@/services/api/sessionAPI'
import type { Checkpoint } from '@/services/api/types'
import { formatDuration } from '@/utils/tools'
import { notifyVersionRestored, requestVersionDiff } from '@/utils/versionEvents'

/**
 * 一轮结束后的存档卡片（对应源码 pages/Chat/components/checkpoint/CheckpointCard.tsx）。
 * 耗时、文件数、恢复，以及「查看改动」——后者让右侧工作区切到历史 tab 并展开这一版。
 */
export function CheckpointCard({ checkpoint, sessionId }: { checkpoint: Checkpoint; sessionId: string }) {
  const [open, setOpen] = useState(false)
  const [restoring, setRestoring] = useState(false)
  const failed = checkpoint.status === 'failed'

  const restore = async () => {
    setRestoring(true)
    try {
      const { restoredFiles } = await sessionAPI.restoreVersion(sessionId, checkpoint.versionId)
      toast.success(`已恢复到该版本（${restoredFiles} 个文件）`)
      setOpen(false)
      notifyVersionRestored()
    } catch (err) {
      toast.error(`恢复失败：${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setRestoring(false)
    }
  }

  return (
    <div className="mt-2 flex items-center justify-between rounded-lg border border-border bg-card px-3 py-2 text-sm">
      <div className="flex min-w-0 items-center gap-3 text-muted-foreground">
        <span className="flex shrink-0 items-center gap-1.5">
          {failed ? <TriangleAlert className="size-4 text-destructive" /> : <CheckCheck className="size-4" />}
          {failed ? '存档失败' : '存档'}
        </span>
        {!failed && checkpoint.durationMs > 0 && (
          <span className="flex shrink-0 items-center gap-0.5 font-mono text-xs text-muted-foreground/70">
            <Clock className="size-3" />
            <span aria-label="本轮耗时">{formatDuration(checkpoint.durationMs)}</span>
          </span>
        )}
        {!failed && <span className="shrink-0 text-xs text-muted-foreground/70">{checkpoint.filesCount} 个文件</span>}
        {failed && checkpoint.failureReason && <span className="truncate text-xs">{checkpoint.failureReason}</span>}
      </div>

      {!failed && (
        <div className="flex shrink-0 items-center gap-1">
          <Button
            variant="ghost"
            size="icon"
            className="size-7"
            aria-label="查看改动"
            title="查看这一轮改了什么"
            onClick={() => requestVersionDiff(checkpoint.versionId)}
          >
            <FileDiff className="size-4" />
          </Button>
          <Popover open={open} onOpenChange={setOpen}>
            <PopoverTrigger asChild>
              <Button variant="ghost" size="icon" className="size-7 shrink-0" aria-label="恢复到此处" disabled={restoring}>
                <Undo2 className="size-4" />
              </Button>
            </PopoverTrigger>
            <PopoverContent align="end" className="w-auto p-3">
              <p className="mb-3 text-sm">把文件恢复到这一轮的样子？会覆盖同名文件，之后新建的文件保留。</p>
              <div className="flex justify-end gap-2">
                <Button variant="outline" size="sm" onClick={() => setOpen(false)}>
                  取消
                </Button>
                <Button size="sm" disabled={restoring} onClick={() => void restore()}>
                  {restoring ? '恢复中…' : '确认恢复'}
                </Button>
              </div>
            </PopoverContent>
          </Popover>
        </div>
      )}
    </div>
  )
}
