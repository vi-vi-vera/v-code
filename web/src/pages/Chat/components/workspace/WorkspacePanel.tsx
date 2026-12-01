import { RefreshCw, Save } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { fileAPI } from '@/services/api/fileAPI'
import { previewAPI } from '@/services/api/previewAPI'
import type { WorkspaceFile } from '@/services/api/types'
import { useSessionStore } from '@/stores/sessionStore'
import { VERSION_RESTORED_EVENT, VIEW_VERSION_DIFF_EVENT } from '@/utils/versionEvents'
import { CodeEditor, languageFromPath } from './CodeEditor'
import { DeployPanel } from './DeployPanel'
import { FileTree } from './FileTree'
import { PreviewPanel } from './PreviewPanel'
import { ResizeHandle } from './ResizeHandle'
import { VersionHistoryPanel, type FocusedVersion } from './VersionHistoryPanel'

type Props = {
  sessionId: string
  /** 整个工作区的宽度，由聊天页的分隔条调整 */
  width: number
  /** 文件树的宽度；编辑器占剩下的 */
  treeWidth: number
  onTreeResize: (deltaX: number) => void
}

type Tab = 'files' | 'preview' | 'history' | 'deploy'

/** 右侧工作区：文件树 + 编辑器、实时预览、版本历史、静态发布四个 tab。 */
export function WorkspacePanel({ sessionId, width, treeWidth, onTreeResize }: Props) {
  const isChatRunning = useSessionStore((s) => s.isChatRunning)
  const [tab, setTab] = useState<Tab>('files')
  const [previewRefreshKey, setPreviewRefreshKey] = useState(0)
  const [focusedVersion, setFocusedVersion] = useState<FocusedVersion | null>(null)
  const [files, setFiles] = useState<WorkspaceFile[]>([])
  const [selected, setSelected] = useState<string | null>(null)
  const [content, setContent] = useState('')
  const [draft, setDraft] = useState('')
  const [truncated, setTruncated] = useState(false)
  const [loadingFile, setLoadingFile] = useState(false)
  const [saving, setSaving] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const dirty = selected !== null && draft !== content

  const refreshFiles = useCallback(async () => {
    try {
      const result = await fileAPI.listFiles(sessionId)
      setFiles(Array.isArray(result.files) ? result.files : [])
      setNotice(null)
    } catch (err) {
      setNotice(`读取文件列表失败：${err instanceof Error ? err.message : String(err)}`)
    }
  }, [sessionId])

  useEffect(() => {
    void refreshFiles()
  }, [refreshFiles])

  // AI 一轮结束时：重新列文件，并按启动清单拉起预览（已在跑时后端幂等直接返回）
  const wasRunning = useRef(isChatRunning)
  useEffect(() => {
    if (wasRunning.current && !isChatRunning) {
      void refreshFiles()
      void previewAPI.startPreview(sessionId).catch(() => {})
      setPreviewRefreshKey((value) => value + 1)
    }
    wasRunning.current = isChatRunning
  }, [isChatRunning, refreshFiles, sessionId])

  // 聊天区的存档卡片点「查看改动」：自动切到历史 tab 并展开那一版
  useEffect(() => {
    const onViewDiff = (event: Event) => {
      const versionId = (event as CustomEvent<string>).detail
      if (!versionId) return
      setFocusedVersion((prev) => ({ versionId, nonce: (prev?.nonce ?? 0) + 1 }))
      setTab('history')
    }
    window.addEventListener(VIEW_VERSION_DIFF_EVENT, onViewDiff)
    return () => window.removeEventListener(VIEW_VERSION_DIFF_EVENT, onViewDiff)
  }, [])

  // 恢复成功后：文件树和预览都要刷新（历史面板自己监听同一事件刷新列表）
  useEffect(() => {
    const onRestored = () => {
      void refreshFiles()
      void previewAPI.startPreview(sessionId).catch(() => {})
      setPreviewRefreshKey((value) => value + 1)
    }
    window.addEventListener(VERSION_RESTORED_EVENT, onRestored)
    return () => window.removeEventListener(VERSION_RESTORED_EVENT, onRestored)
  }, [refreshFiles, sessionId])

  // 当前打开的文件被 AI 删掉了：清空编辑区，别留着旧内容
  useEffect(() => {
    if (selected && !files.some((f) => f.path === selected)) {
      setSelected(null)
      setContent('')
      setDraft('')
    }
  }, [files, selected])

  const openFile = useCallback(
    async (path: string) => {
      if (dirty && !window.confirm('有未保存的改动，确定放弃吗？')) return
      setSelected(path)
      setLoadingFile(true)
      setNotice(null)
      try {
        const result = await fileAPI.readFile(sessionId, path)
        setContent(result.content)
        setDraft(result.content)
        setTruncated(result.truncated)
      } catch (err) {
        setNotice(`读取文件失败：${err instanceof Error ? err.message : String(err)}`)
        setContent('')
        setDraft('')
      } finally {
        setLoadingFile(false)
      }
    },
    [dirty, sessionId],
  )

  const save = useCallback(async () => {
    if (!selected || saving || draft === content) return
    setSaving(true)
    try {
      const result = await fileAPI.syncFiles(sessionId, { files: { [selected]: draft } })
      if (result.failedFiles > 0) throw new Error(result.errors[0]?.error ?? '保存失败')
      setContent(draft)
      await refreshFiles()
      setPreviewRefreshKey((value) => value + 1)
      setNotice('已保存')
    } catch (err) {
      setNotice(`保存失败：${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setSaving(false)
    }
  }, [selected, saving, draft, content, sessionId, refreshFiles])

  return (
    <aside className="hidden shrink-0 flex-col border-l lg:flex" style={{ width }}>
      <div className="flex h-10 shrink-0 items-center justify-between border-b px-2">
        <div className="flex gap-1">
          <Button size="sm" variant={tab === 'files' ? 'secondary' : 'ghost'} onClick={() => setTab('files')}>
            文件
          </Button>
          <Button size="sm" variant={tab === 'preview' ? 'secondary' : 'ghost'} onClick={() => setTab('preview')}>
            预览
          </Button>
          <Button
            size="sm"
            variant={tab === 'history' ? 'secondary' : 'ghost'}
            onClick={() => {
              setFocusedVersion(null)
              setTab('history')
            }}
          >
            版本
          </Button>
          <Button size="sm" variant={tab === 'deploy' ? 'secondary' : 'ghost'} onClick={() => setTab('deploy')}>
            发布
          </Button>
        </div>
        {tab === 'files' && (
          <Button variant="ghost" size="icon-sm" aria-label="刷新文件列表" onClick={() => void refreshFiles()}>
            <RefreshCw />
          </Button>
        )}
      </div>

      {tab === 'files' ? (
        <div className="flex min-h-0 flex-1">
          <div className="shrink-0 border-r" style={{ width: treeWidth }}>
            <FileTree files={files} selected={selected} onSelect={(path) => void openFile(path)} />
          </div>
          <ResizeHandle label="调整文件树与编辑器宽度" onDrag={onTreeResize} />

          <div className="flex min-w-0 flex-1 flex-col">
            {selected ? (
              <>
                <div className="flex h-9 shrink-0 items-center justify-between gap-2 border-b px-2">
                  <span className="truncate text-xs text-muted-foreground" title={selected}>{selected}</span>
                  <Button size="sm" variant="ghost" disabled={!dirty || saving} onClick={() => void save()}>
                    <Save />
                    {saving ? '保存中…' : '保存'}
                  </Button>
                </div>
                <div className="min-h-0 flex-1">
                  {loadingFile ? (
                    <p className="p-3 text-xs text-muted-foreground">读取中…</p>
                  ) : (
                    <CodeEditor value={draft} language={languageFromPath(selected)} onChange={setDraft} onSave={() => void save()} />
                  )}
                </div>
                {truncated && <p className="shrink-0 border-t px-2 py-1 text-xs text-muted-foreground">文件超过 1MB，只显示前 1MB，保存会覆盖原文件</p>}
              </>
            ) : (
              <p className="p-4 text-xs text-muted-foreground">从左边选一个文件查看内容</p>
            )}
          </div>
        </div>
      ) : tab === 'preview' ? (
        <PreviewPanel sessionId={sessionId} refreshKey={previewRefreshKey} />
      ) : tab === 'history' ? (
        <VersionHistoryPanel sessionId={sessionId} focusVersion={focusedVersion} />
      ) : (
        <DeployPanel sessionId={sessionId} />
      )}

      {notice && <p className="shrink-0 border-t px-3 py-1.5 text-xs text-muted-foreground">{notice}</p>}
    </aside>
  )
}
