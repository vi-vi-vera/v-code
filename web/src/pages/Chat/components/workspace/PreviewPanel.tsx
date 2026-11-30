import { ExternalLink, RefreshCw } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { previewAPI } from '@/services/api/previewAPI'
import type { PreviewState } from '@/services/api/types'

/**
 * 右侧「预览」tab：状态由后端下发，地址同源（/preview/{projectId}/）。
 * 首版不代理 HMR 的 WebSocket，改完代码点刷新（或保存文件）即可重新加载 iframe。
 */
export function PreviewPanel({ sessionId, refreshKey }: { sessionId: string; refreshKey: number }) {
  const [state, setState] = useState<PreviewState | null>(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [nonce, setNonce] = useState(0)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      setState(await previewAPI.getPreview(sessionId))
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setLoading(false)
    }
  }, [sessionId])

  useEffect(() => {
    void load()
  }, [load])

  // 启动中每 2 秒查一次状态，直到 running / error
  useEffect(() => {
    if (state?.status !== 'starting') return
    const timer = setInterval(() => void load(), 2000)
    return () => clearInterval(timer)
  }, [state?.status, load])

  // 文件保存后让 iframe 重新加载
  useEffect(() => {
    if (refreshKey > 0) setNonce((value) => value + 1)
  }, [refreshKey])

  const start = async () => {
    setBusy(true)
    try {
      setState(await previewAPI.startPreview(sessionId))
      setError(null)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-9 shrink-0 items-center gap-1 border-b px-2">
        <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground" title={state?.url}>
          {state?.url || '预览'}
        </span>
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label="刷新预览"
          disabled={state?.status !== 'running'}
          onClick={() => setNonce((value) => value + 1)}
        >
          <RefreshCw />
        </Button>
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label="在新窗口打开预览"
          disabled={state?.status !== 'running'}
          onClick={() => state?.url && window.open(state.url, '_blank')}
        >
          <ExternalLink />
        </Button>
      </div>

      <div className="min-h-0 flex-1">
        {loading ? (
          <p className="p-4 text-xs text-muted-foreground">检查预览状态…</p>
        ) : state?.status === 'running' ? (
          <iframe title="项目预览" className="h-full w-full border-0" src={`${state.url}?__vcode_refresh=${nonce}`} />
        ) : (
          <div className="flex h-full flex-col items-center justify-center gap-3 p-4 text-center">
            <p className="text-xs text-muted-foreground">
              {state?.status === 'starting'
                ? '正在启动预览服务…'
                : state?.status === 'error'
                  ? `启动失败：${state.error}`
                  : '预览还没启动'}
            </p>
            <Button size="sm" disabled={busy || state?.status === 'starting'} onClick={() => void start()}>
              {busy ? '启动中…' : state?.status === 'error' ? '重试' : '启动预览'}
            </Button>
          </div>
        )}
      </div>

      {error && <p className="shrink-0 border-t px-3 py-1.5 text-xs text-destructive">{error}</p>}
    </div>
  )
}
