import { BarChart3 } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { usageAPI } from '@/services/api/usageAPI'
import type { UsageSummary as UsageData } from '@/services/api/types'
import { formatDuration } from '@/utils/tools'

const EMPTY_TOTALS = { turns: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, durationMs: 0 }
const number = (value: number) => value.toLocaleString()
const duration = (ms: number) => (ms > 0 ? formatDuration(ms) : '0s')
const tokens = (row: { inputTokens: number; outputTokens: number; cacheReadTokens: number }) =>
  row.inputTokens + row.outputTokens + row.cacheReadTokens

/** 项目列表页顶部的用量概览：三个数字 + 一个明细弹窗，不新增页面/路由。 */
export function UsageSummary() {
  const [data, setData] = useState<UsageData | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [open, setOpen] = useState(false)

  const load = useCallback(async () => {
    try {
      setData(await usageAPI.summary())
      setError(null)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const totals = data?.totals ?? EMPTY_TOTALS
  const byProject = data?.byProject ?? []
  const recent = data?.recent ?? []

  return (
    <section aria-label="用量概览" className="mb-6 rounded-md border p-4">
      <div className="flex items-center gap-2">
        <BarChart3 className="size-4 text-muted-foreground" />
        <h2 className="text-sm font-medium">用量概览</h2>
        <Button type="button" size="sm" variant="ghost" className="ml-auto" onClick={() => setOpen(true)}>
          查看明细
        </Button>
      </div>
      {error ? (
        <p role="alert" className="mt-2 text-xs text-destructive">
          {error}{' '}
          <button type="button" className="underline" onClick={() => void load()}>重试</button>
        </p>
      ) : !data ? (
        <p className="mt-2 text-xs text-muted-foreground">读取用量…</p>
      ) : (
        <div className="mt-3 grid grid-cols-3 gap-2 text-center">
          <Stat label="对话轮次" value={number(totals.turns)} />
          <Stat label="Token 总量" value={number(tokens(totals))} />
          <Stat label="总耗时" value={duration(totals.durationMs)} />
        </div>
      )}

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[80vh] max-w-2xl overflow-y-auto">
          <DialogHeader>
            <DialogTitle>用量明细</DialogTitle>
          </DialogHeader>
          <h3 className="mt-2 text-sm font-medium">按项目</h3>
          {byProject.length === 0 ? (
            <Empty />
          ) : (
            <table className="w-full text-xs">
              <thead>
                <tr className="text-left text-muted-foreground">
                  <th className="py-1">项目</th><th>轮次</th><th>Token</th><th>耗时</th>
                </tr>
              </thead>
              <tbody>
                {byProject.map((row) => (
                  <tr key={row.projectId} className="border-t">
                    <td className="py-1">{row.projectName}</td>
                    <td>{row.turns}</td>
                    <td>{number(tokens(row))}</td>
                    <td>{duration(row.durationMs)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <h3 className="mt-4 text-sm font-medium">最近轮次</h3>
          {recent.length === 0 ? (
            <Empty />
          ) : (
            <table className="w-full text-xs">
              <thead>
                <tr className="text-left text-muted-foreground">
                  <th className="py-1">时间</th><th>项目</th><th>状态</th><th>Token</th><th>耗时</th>
                </tr>
              </thead>
              <tbody>
                {recent.map((row) => (
                  <tr key={row.conversationId} className="border-t">
                    <td className="py-1">{new Date(row.createdAt).toLocaleString()}</td>
                    <td className="truncate">{row.projectName}</td>
                    <td>{row.status}</td>
                    <td>{number(tokens(row))}</td>
                    <td>{duration(row.durationMs)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </DialogContent>
      </Dialog>
    </section>
  )
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-md bg-muted/40 px-2 py-2">
      <p className="text-lg font-semibold">{value}</p>
      <p className="text-xs text-muted-foreground">{label}</p>
    </div>
  )
}

function Empty() {
  return <p className="py-2 text-xs text-muted-foreground">还没有完成的对话</p>
}
