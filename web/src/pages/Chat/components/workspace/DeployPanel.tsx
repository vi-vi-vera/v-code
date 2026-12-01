import { ExternalLink, RefreshCw, Rocket } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { deployAPI } from '@/services/api/deployAPI'
import type { DeploymentInfo, DeploymentList, DeploymentStatus } from '@/services/api/types'

const STATUS_LABEL: Record<DeploymentStatus, string> = {
  building: '构建中',
  success: '已发布',
  failed: '失败',
  offline: '已下线',
}
const STATUS_STYLE: Record<DeploymentStatus, string> = {
  building: 'text-amber-600',
  success: 'text-emerald-600',
  failed: 'text-destructive',
  offline: 'text-muted-foreground',
}

/** 右侧「发布」tab：一键发布、构建状态轮询、站点地址、部署历史与下线 */
export function DeployPanel({ sessionId }: { sessionId: string }) {
  const [data, setData] = useState<DeploymentList | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [pollingId, setPollingId] = useState<string | null>(null)
  const [confirmId, setConfirmId] = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      const result = await deployAPI.listDeployments(sessionId)
      setData(result)
      setError(null)
      // 切走再回来时，若还有构建中的记录就接着轮询
      const building = result.deployments.find((row) => row.status === 'building')
      if (building) setPollingId((prev) => prev ?? building.id)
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

  // 构建中每 2 秒查一次状态，结束后重新拉历史（与预览面板的 starting 轮询一致）
  useEffect(() => {
    if (!pollingId) return
    let cancelled = false
    const check = async () => {
      try {
        const row = await deployAPI.getStatus(sessionId, pollingId)
        if (cancelled || row.status === 'building') return
        setPollingId(null)
        await load()
        if (row.status === 'success') toast.success('发布成功，站点已更新')
        else if (row.status === 'failed') toast.error(`发布失败：${row.error ?? '未知原因'}`)
      } catch (err) {
        if (!cancelled) {
          setPollingId(null)
          setError(err instanceof Error ? err.message : String(err))
        }
      }
    }
    void check()
    const timer = setInterval(() => void check(), 2000)
    return () => {
      cancelled = true
      clearInterval(timer)
    }
  }, [pollingId, sessionId, load])

  const publish = async () => {
    setBusy(true)
    setError(null)
    try {
      const result = await deployAPI.publish(sessionId)
      setPollingId(result.deploymentId)
      await load()
    } catch (err) {
      setError(`发布失败：${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setBusy(false)
    }
  }

  const offline = async (deploymentId: string) => {
    setBusy(true)
    try {
      await deployAPI.offline(sessionId, deploymentId)
      setConfirmId(null)
      await load()
      toast.success('站点已下线')
    } catch (err) {
      setError(`下线失败：${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setBusy(false)
    }
  }

  const active = data?.activeDeploymentId ?? null
  const siteUrl = data?.url ?? ''

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-9 shrink-0 items-center gap-1 border-b px-2">
        <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground" title={siteUrl}>
          {active ? siteUrl : '还没有发布'}
        </span>
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label="在新窗口打开站点"
          disabled={!active}
          onClick={() => window.open(siteUrl, '_blank')}
        >
          <ExternalLink />
        </Button>
        {active && (
          <Popover open={confirmId === active} onOpenChange={(next) => setConfirmId(next ? active : null)}>
            <PopoverTrigger asChild>
              <Button size="sm" variant="ghost" disabled={busy} aria-label="下线站点">
                下线
              </Button>
            </PopoverTrigger>
            <PopoverContent align="end" className="w-auto p-3">
              <p className="mb-3 text-sm">下线后这个地址将无法访问，历史记录会保留。确定下线吗？</p>
              <div className="flex justify-end">
                <Button size="sm" disabled={busy} onClick={() => void offline(active)}>
                  {busy ? '处理中…' : '确认下线'}
                </Button>
              </div>
            </PopoverContent>
          </Popover>
        )}
        <Button size="sm" disabled={busy || !!pollingId} onClick={() => void publish()}>
          <Rocket />
          {pollingId ? '构建中…' : active ? '重新发布' : '发布网站'}
        </Button>
        <Button size="icon-sm" variant="ghost" aria-label="刷新部署历史" onClick={() => void load()}>
          <RefreshCw />
        </Button>
      </div>

      {error && <p className="shrink-0 border-b px-3 py-1.5 text-xs text-destructive">{error}</p>}

      <div className="min-h-0 flex-1 overflow-y-auto">
        {loading ? (
          <p className="p-4 text-xs text-muted-foreground">读取部署历史…</p>
        ) : !data || data.deployments.length === 0 ? (
          <p className="p-4 text-xs text-muted-foreground">还没有发布记录。点右上角「发布网站」把当前代码发布成静态站点。</p>
        ) : (
          <ul>
            {data.deployments.map((row: DeploymentInfo) => (
              <li key={row.id} className="border-b px-3 py-2">
                <div className="flex items-start justify-between gap-2">
                  <span className="text-xs">
                    <span className={STATUS_STYLE[row.status]}>[{STATUS_LABEL[row.status]}]</span>{' '}
                    <span className="text-muted-foreground">{new Date(row.createdAt).toLocaleString()}</span>
                  </span>
                  <span className="shrink-0 text-xs text-muted-foreground">
                    {row.fileCount} 个文件 · {Math.ceil(row.totalSize / 1024)} KB
                  </span>
                </div>
                {row.status === 'building' && <p className="mt-0.5 text-xs text-muted-foreground">正在沙箱里构建，完成后会自动刷新…</p>}
                {row.status === 'failed' && row.error && <p className="mt-0.5 break-all text-xs text-destructive">{row.error}</p>}
                {row.id === active && <p className="mt-0.5 text-xs text-emerald-600">当前对外显示的这一版</p>}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  )
}
