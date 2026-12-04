import { ArrowLeft, Ellipsis, Pencil, Pin, PinOff, Trash2 } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router'
import { toast } from 'sonner'
import { UserMenu } from '@/components/UserMenu'
import { Button } from '@/components/ui/button'
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { projectAPI } from '@/services/api/projectAPI'
import { sessionAPI } from '@/services/api/sessionAPI'
import type { ProjectSummary } from '@/services/api/types'
import { clearPendingImport, readPendingImport } from '@/utils/pendingImport'
import { UsageSummary } from './components/UsageSummary'

const PAGE_SIZE = 20

/** 置顶在前，再按更新时间倒序（与源码 Projects 页的前端排序一致） */
function sortProjects(list: ProjectSummary[]) {
  return [...list].sort((a, b) => Number(b.isPinned) - Number(a.isPinned) || b.updatedAt.localeCompare(a.updatedAt))
}

/**
 * 项目列表（对应源码 pages/Projects）：滚动到底自动加载下一页，支持置顶、重命名、删除。
 */
export function ProjectsPage() {
  const [projects, setProjects] = useState<ProjectSummary[]>([])
  const [total, setTotal] = useState(0)
  const [offset, setOffset] = useState(0)
  const [loading, setLoading] = useState(false)
  const loadingRef = useRef(false)
  const [renaming, setRenaming] = useState<ProjectSummary | null>(null)
  const [deleting, setDeleting] = useState<ProjectSummary | null>(null)
  const sentinelRef = useRef<HTMLDivElement | null>(null)
  const hasMore = offset < total
  const navigate = useNavigate()
  /** 首页发起、还没等到结果的那次导入；成功后自动打开项目页 */
  const [pendingTargetId, setPendingTargetId] = useState<string | null>(() => readPendingImport())

  /** 有导入任务时每 2 秒只刷新状态字段，不重置分页（避免把已加载的项目冲掉） */
  const refreshImportStatus = useCallback(async () => {
    try {
      const res = await projectAPI.listProjects({ limit: 100, offset: 0 })
      const byId = new Map(res.projects.map((p) => [p.projectId, p]))
      setProjects((prev) =>
        prev.map((p) => {
          const fresh = byId.get(p.projectId)
          return fresh ? { ...p, importStatus: fresh.importStatus, importError: fresh.importError } : p
        }),
      )
      if (pendingTargetId) {
        const target = byId.get(pendingTargetId)
        if (target?.importStatus === 'success') {
          clearPendingImport()
          setPendingTargetId(null)
          navigate(`/code/${target.sessionId}`)
        } else if (
          (target && target.importStatus !== 'pending' && target.importStatus !== 'running') ||
          (!target && res.projects.length < 100)
        ) {
          // 失败、已是普通项目、或项目已被删：不再等，留在列表页（失败原因显示在列表项上）
          clearPendingImport()
          setPendingTargetId(null)
        }
      }
    } catch {
      // 轮询失败不弹提示，下一轮继续
    }
  }, [navigate, pendingTargetId])

  const hasActiveImport = projects.some((p) => p.importStatus === 'pending' || p.importStatus === 'running')
  useEffect(() => {
    if (!hasActiveImport && !pendingTargetId) return
    // 刚从首页跳过来时立刻查一次（可能已经导入完了），之后每 2 秒查一次
    if (pendingTargetId) void refreshImportStatus()
    const timer = setInterval(() => void refreshImportStatus(), 2000)
    return () => clearInterval(timer)
  }, [hasActiveImport, pendingTargetId, refreshImportStatus])

  const loadMore = useCallback(async (from: number) => {
    if (loadingRef.current) return
    loadingRef.current = true
    setLoading(true)
    try {
      const res = await projectAPI.listProjects({ limit: PAGE_SIZE, offset: from })
      setProjects((prev) => sortProjects(from === 0 ? res.projects : [...prev, ...res.projects]))
      setTotal(res.total)
      setOffset(from + res.projects.length)
    } catch (err) {
      toast.error(`加载项目失败：${err instanceof Error ? err.message : String(err)}`)
    } finally {
      loadingRef.current = false
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadMore(0)
  }, [loadMore])

  // 无限滚动：底部哨兵元素进入视口时加载下一页
  useEffect(() => {
    const el = sentinelRef.current
    if (!el || !hasMore) return
    const observer = new IntersectionObserver((entries) => {
      if (entries[0]?.isIntersecting) void loadMore(offset)
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [hasMore, offset, loadMore])

  // 置顶：先改界面（乐观更新），失败再改回来
  const togglePin = async (project: ProjectSummary) => {
    const pinned = !project.isPinned
    const apply = (isPinned: boolean) =>
      setProjects((prev) => sortProjects(prev.map((p) => (p.projectId === project.projectId ? { ...p, isPinned } : p))))
    apply(pinned)
    try {
      await projectAPI.updateProject(project.projectId, { pinned })
    } catch (err) {
      apply(!pinned)
      toast.error(`操作失败：${err instanceof Error ? err.message : String(err)}`)
    }
  }

  const rename = async (project: ProjectSummary, name: string) => {
    try {
      const updated = await projectAPI.updateProject(project.projectId, { name })
      setProjects((prev) => prev.map((p) => (p.projectId === project.projectId ? { ...p, name: updated.name } : p)))
      setRenaming(null)
    } catch (err) {
      toast.error(`重命名失败：${err instanceof Error ? err.message : String(err)}`)
    }
  }

  const remove = async (project: ProjectSummary) => {
    try {
      await sessionAPI.deleteSession(project.sessionId)
      setProjects((prev) => prev.filter((p) => p.projectId !== project.projectId))
      setTotal((t) => t - 1)
      setOffset((o) => o - 1)
      setDeleting(null)
    } catch (err) {
      toast.error(`删除失败：${err instanceof Error ? err.message : String(err)}`)
    }
  }

  return (
    <main className="mx-auto max-w-3xl px-4 py-8">
      <div className="mb-6 flex items-center gap-2">
        <Button asChild variant="ghost" size="icon-sm" aria-label="返回首页">
          <Link to="/">
            <ArrowLeft />
          </Link>
        </Button>
        <h1 className="text-xl font-semibold">全部项目</h1>
        <span className="text-sm text-muted-foreground">{total}</span>
        <div className="ml-auto">
          <UserMenu />
        </div>
      </div>

      <UsageSummary />

      {!loading && projects.length === 0 && <p className="text-sm text-muted-foreground">还没有项目，去首页新建一个吧</p>}

      <ul className="divide-y rounded-md border">
        {projects.map((p) => {
          const importing = p.importStatus === 'pending' || p.importStatus === 'running'
          return (
            <li key={p.projectId} className="flex items-center gap-2 px-3 py-2 hover:bg-accent/50">
              {p.isPinned && <Pin className="size-3.5 shrink-0 text-muted-foreground" aria-label="已置顶" />}
              {importing ? (
                <span className="min-w-0 flex-1 truncate text-sm text-muted-foreground" aria-label={`${p.name} 导入中`}>
                  {p.name}
                </span>
              ) : (
                <Link to={`/code/${p.sessionId}`} className="min-w-0 flex-1 truncate text-sm">
                  {p.name}
                </Link>
              )}
              {importing && <span className="shrink-0 rounded-full bg-muted px-2 py-0.5 text-xs text-muted-foreground">导入中…</span>}
              {p.importStatus === 'failed' && (
                <span className="min-w-0 truncate text-xs text-destructive" title={p.importError ?? undefined}>
                  导入失败：{p.importError}
                </span>
              )}
              <span className="shrink-0 text-xs text-muted-foreground">{new Date(p.updatedAt).toLocaleString()}</span>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="ghost" size="icon-sm" aria-label={`${p.name} 的操作`}>
                    <Ellipsis />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem onSelect={() => void togglePin(p)}>
                    {p.isPinned ? <PinOff /> : <Pin />}
                    {p.isPinned ? '取消置顶' : '置顶'}
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => setRenaming(p)}>
                    <Pencil />
                    重命名
                  </DropdownMenuItem>
                  <DropdownMenuItem variant="destructive" onSelect={() => setDeleting(p)}>
                    <Trash2 />
                    删除
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </li>
          )
        })}
      </ul>
      <div ref={sentinelRef} className="h-8" />
      {loading && <p className="text-center text-sm text-muted-foreground">加载中…</p>}

      <RenameDialog project={renaming} onClose={() => setRenaming(null)} onSubmit={rename} />

      <Dialog open={!!deleting} onOpenChange={(open) => !open && setDeleting(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>删除项目</DialogTitle>
            <DialogDescription>“{deleting?.name}”及其全部对话和沙箱都会被删除，无法恢复。</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="outline">取消</Button>
            </DialogClose>
            <Button variant="destructive" onClick={() => deleting && void remove(deleting)}>
              删除
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </main>
  )
}

function RenameDialog({
  project,
  onClose,
  onSubmit,
}: {
  project: ProjectSummary | null
  onClose: () => void
  onSubmit: (project: ProjectSummary, name: string) => void
}) {
  const [name, setName] = useState('')
  useEffect(() => setName(project?.name ?? ''), [project])
  const trimmed = name.trim()

  return (
    <Dialog open={!!project} onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault()
            if (project && trimmed) onSubmit(project, trimmed)
          }}
        >
          <DialogHeader>
            <DialogTitle>重命名项目</DialogTitle>
          </DialogHeader>
          <input
            aria-label="项目名称"
            className="h-9 rounded-md border px-3 text-sm outline-none focus:border-ring"
            value={name}
            maxLength={100}
            onChange={(e) => setName(e.target.value)}
            autoFocus
          />
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="outline">
                取消
              </Button>
            </DialogClose>
            <Button type="submit" disabled={!trimmed}>
              保存
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
