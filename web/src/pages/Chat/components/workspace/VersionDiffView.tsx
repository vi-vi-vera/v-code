import { ArrowLeft, FileDiff } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { DiffEditor } from '@monaco-editor/react'
import { Button } from '@/components/ui/button'
import { versionAPI } from '@/services/api/versionAPI'
import type { VersionDiffFile, VersionDiffResult } from '@/services/api/types'
import { languageFromPath } from './CodeEditor'

const CHANGE_STYLE: Record<VersionDiffFile['changeType'], string> = {
  added: 'text-emerald-600',
  modified: 'text-amber-600',
  deleted: 'text-rose-600',
}
const CHANGE_LABEL: Record<VersionDiffFile['changeType'], string> = {
  added: '新增',
  modified: '修改',
  deleted: '删除',
}

type Props = {
  sessionId: string
  versionId: string
  title: string
  onBack: () => void
}

/** 版本详情：左边变更文件清单，右边用 Monaco 做新旧对照。点文件才拉正文（index/file 两种模式） */
export function VersionDiffView({ sessionId, versionId, title, onBack }: Props) {
  const [index, setIndex] = useState<VersionDiffResult | null>(null)
  const [selectedPath, setSelectedPath] = useState<string | null>(null)
  const [detail, setDetail] = useState<VersionDiffFile | null>(null)
  const [loadingDetail, setLoadingDetail] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    setIndex(null)
    setSelectedPath(null)
    setDetail(null)
    setError(null)
    void versionAPI
      .getDiff(sessionId, { to: versionId })
      .then((result) => {
        if (!cancelled) setIndex(result)
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err))
      })
    return () => {
      cancelled = true
    }
  }, [sessionId, versionId])

  const openFile = useCallback(
    async (file: VersionDiffFile) => {
      setSelectedPath(file.filePath)
      setError(null)
      // 二进制 / 超大文件后端不给正文，直接显示占位，不必再发一次请求
      if (file.isBinary || file.tooLarge) {
        setDetail(null)
        return
      }
      setLoadingDetail(true)
      try {
        const result = await versionAPI.getDiff(sessionId, { to: versionId, filePath: file.filePath })
        setDetail(result.files[0] ?? null)
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err))
      } finally {
        setLoadingDetail(false)
      }
    },
    [sessionId, versionId],
  )

  const selectedFile = index?.files.find((file) => file.filePath === selectedPath) ?? null

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-9 shrink-0 items-center gap-2 border-b px-2">
        <Button size="icon-sm" variant="ghost" aria-label="返回版本列表" onClick={onBack}>
          <ArrowLeft />
        </Button>
        <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground" title={title}>
          {title || '版本改动'}
        </span>
        {index && (
          <span className="shrink-0 text-xs text-muted-foreground">
            {index.stats.filesChanged} 个文件
            <span className="ml-1 text-emerald-600">+{index.stats.insertions}</span>
            <span className="ml-1 text-rose-600">-{index.stats.deletions}</span>
          </span>
        )}
      </div>

      {error && <p className="shrink-0 border-b px-3 py-1.5 text-xs text-destructive">{error}</p>}

      <div className="flex min-h-0 min-w-0 flex-1">
        <div className="w-40 shrink-0 overflow-y-auto border-r">
          {!index ? (
            <p className="p-3 text-xs text-muted-foreground">读取改动…</p>
          ) : index.files.length === 0 ? (
            <p className="p-3 text-xs text-muted-foreground">这一轮没有文件变化</p>
          ) : (
            <ul className="py-1">
              {index.files.map((file) => (
                <li key={file.filePath}>
                  <button
                    type="button"
                    className={`w-full truncate px-2 py-1 text-left text-xs hover:bg-accent ${
                      selectedPath === file.filePath ? 'bg-accent' : ''
                    }`}
                    title={file.filePath}
                    onClick={() => void openFile(file)}
                  >
                    <span className={CHANGE_STYLE[file.changeType]}>[{CHANGE_LABEL[file.changeType]}]</span>{' '}
                    <span className="break-all">{file.filePath}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          {!selectedFile ? (
            <div className="flex h-full flex-col items-center justify-center gap-2 p-4 text-center text-xs text-muted-foreground">
              <FileDiff />
              <p>从左边选一个文件查看改动</p>
            </div>
          ) : selectedFile.isBinary || selectedFile.tooLarge ? (
            <p className="p-4 text-xs text-muted-foreground">
              {selectedFile.isBinary ? '二进制文件' : '文件过大'}，只显示变更统计，不展示正文
            </p>
          ) : loadingDetail || !detail ? (
            <p className="p-4 text-xs text-muted-foreground">读取文件内容…</p>
          ) : (
            <DiffEditor
              height="100%"
              theme="vs"
              language={languageFromPath(selectedFile.filePath)}
              original={detail.oldContent ?? ''}
              modified={detail.newContent ?? ''}
              loading={<p className="p-3 text-xs text-muted-foreground">编辑器加载中…</p>}
              options={{
                readOnly: true,
                renderSideBySide: true,
                minimap: { enabled: false },
                fontSize: 13,
                automaticLayout: true,
                scrollBeyondLastLine: false,
              }}
            />
          )}
        </div>
      </div>
    </div>
  )
}
