import { Undo2 } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { sessionAPI } from '@/services/api/sessionAPI'
import type { VersionInfo } from '@/services/api/types'
import { versionAPI } from '@/services/api/versionAPI'
import { formatDuration } from '@/utils/tools'
import { notifyVersionRestored, VERSION_RESTORED_EVENT } from '@/utils/versionEvents'
import { VersionDiffView } from './VersionDiffView'

export type FocusedVersion = { versionId: string; nonce: number }

type Props = {
  sessionId: string
  /** 卡片点「查看改动」时传入；nonce 递增保证连点同一个版本也会重新展开 */
  focusVersion: FocusedVersion | null
}

/** 版本历史 tab：列表 → 点「查看改动」进详情；恢复必须二次确认，成功后广播刷新事件 */
export function VersionHistoryPanel({ sessionId, focusVersion }: Props) {
  const [versions, setVersions] = useState<VersionInfo[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [confirmId, setConfirmId] = useState<string | null>(null)
  const [restoring, setRestoring] = useState(false)

  const load = useCallback(async () => {
    try {
      const result = await versionAPI.listVersions(sessionId)
      setVersions(Array.isArray(result.versions) ? result.versions : [])
      setError(null)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setLoading(false)
    }
  }, [sessionId])

  useEffect(() => {
    setLoading(true)
    void load()
  }, [load])

  // 恢复成功后重新拉列表（列表本身不变，但和文件树/预览保持一致）
  useEffect(() => {
    window.addEventListener(VERSION_RESTORED_EVENT, load)
    return () => window.removeEventListener(VERSION_RESTORED_EVENT, load)
  }, [load])

  // 卡片点「查看改动」时展开对应版本；手动点「历史」tab（focusVersion 清空）则回到列表
  useEffect(() => {
    setSelectedId(focusVersion?.versionId ?? null)
  }, [focusVersion])

  const restore = async (versionId: string) => {
    setRestoring(true)
    try {
      const { restoredFiles } = await sessionAPI.restoreVersion(sessionId, versionId)
      toast.success(`已恢复到该版本（${restoredFiles} 个文件）`)
      setConfirmId(null)
      notifyVersionRestored()
      await load()
    } catch (err) {
      toast.error(`恢复失败：${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setRestoring(false)
    }
  }

  if (selectedId) {
    const title = versions.find((version) => version.versionId === selectedId)?.title ?? ''
    return (
      <VersionDiffView sessionId={sessionId} versionId={selectedId} title={title} onBack={() => setSelectedId(null)} />
    )
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {error && <p className="shrink-0 border-b px-3 py-1.5 text-xs text-destructive">{error}</p>}
      <div className="min-h-0 flex-1 overflow-y-auto">
        {loading ? (
          <p className="p-4 text-xs text-muted-foreground">读取版本列表…</p>
        ) : versions.length === 0 ? (
          <p className="p-4 text-xs text-muted-foreground">还没有版本。完成一轮对话后会自动存档。</p>
        ) : (
          <ul>
            {versions.map((version, index) => {
              const ready = version.status === 'ready'
              return (
                <li key={version.versionId} className="border-b px-3 py-2">
                  <div className="flex min-w-0 items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="truncate text-xs font-medium" title={version.title}>
                        v{versions.length - index} {version.title || '（无标题）'}
                      </p>
                      <p className="mt-0.5 text-xs text-muted-foreground">
                        {new Date(version.createdAt).toLocaleString()} · {version.filesCount} 个文件 ·{' '}
                        {formatDuration(version.durationMs)}
                      </p>
                      {!ready && version.failureReason && (
                        <p className="mt-0.5 truncate text-xs text-destructive">{version.failureReason}</p>
                      )}
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={!ready}
                        aria-label={`查看改动 v${versions.length - index}`}
                        onClick={() => setSelectedId(version.versionId)}
                      >
                        查看改动
                      </Button>
                      <Popover
                        open={confirmId === version.versionId}
                        onOpenChange={(next) => setConfirmId(next ? version.versionId : null)}
                      >
                        <PopoverTrigger asChild>
                          <Button
                            size="icon-sm"
                            variant="ghost"
                            disabled={!ready || restoring}
                            aria-label={`恢复到 v${versions.length - index}`}
                          >
                            <Undo2 />
                          </Button>
                        </PopoverTrigger>
                        <PopoverContent align="end" className="w-auto p-3">
                          <p className="mb-3 text-sm">把文件恢复到这一版？会覆盖同名文件，之后新建的文件保留。</p>
                          <div className="flex justify-end">
                            <Button size="sm" disabled={restoring} onClick={() => void restore(version.versionId)}>
                              {restoring ? '恢复中…' : '确认恢复'}
                            </Button>
                          </div>
                        </PopoverContent>
                      </Popover>
                    </div>
                  </div>
                </li>
              )
            })}
          </ul>
        )}
      </div>
    </div>
  )
}
