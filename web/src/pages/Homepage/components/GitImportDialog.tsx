import { useState, type FormEvent } from 'react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { gitAPI } from '@/services/api/gitAPI'
import type { ImportRepoResult } from '@/services/api/types'

const inputClass = 'h-9 w-full rounded-md border px-3 text-sm outline-none placeholder:text-muted-foreground focus:border-ring'

/** 首页输入框下方的「从 Git 导入」：填公开仓库地址，提交后把导入结果交给首页处理。 */
export function GitImportDialog({ onImported }: { onImported: (result: ImportRepoResult) => void }) {
  const [open, setOpen] = useState(false)
  const [url, setUrl] = useState('')
  const [branch, setBranch] = useState('')
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    setBusy(true)
    setError(null)
    try {
      const result = await gitAPI.importRepo({
        url: url.trim(),
        ...(branch.trim() ? { branch: branch.trim() } : {}),
        ...(name.trim() ? { name: name.trim() } : {}),
      })
      setOpen(false)
      setUrl('')
      setBranch('')
      setName('')
      onImported(result)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <Button type="button" variant="outline" size="sm" onClick={() => setOpen(true)}>
        从 Git 导入
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <form className="grid gap-3" onSubmit={(event) => void submit(event)}>
            <DialogHeader>
              <DialogTitle>从 Git 导入</DialogTitle>
              <DialogDescription>填入公开 GitHub 仓库地址。导入在后台进行，完成后项目才能打开。</DialogDescription>
            </DialogHeader>
            <div className="grid gap-1">
              <label className="text-xs text-muted-foreground" htmlFor="git-import-url">仓库地址</label>
              <input
                id="git-import-url"
                aria-label="仓库地址"
                className={inputClass}
                placeholder="https://github.com/owner/repo"
                required
                value={url}
                onChange={(event) => setUrl(event.target.value)}
              />
            </div>
            <div className="grid gap-1">
              <label className="text-xs text-muted-foreground" htmlFor="git-import-branch">分支（可选）</label>
              <input
                id="git-import-branch"
                aria-label="分支（可选）"
                className={inputClass}
                placeholder="留空用仓库默认分支"
                value={branch}
                onChange={(event) => setBranch(event.target.value)}
              />
            </div>
            <div className="grid gap-1">
              <label className="text-xs text-muted-foreground" htmlFor="git-import-name">项目名称（可选）</label>
              <input
                id="git-import-name"
                aria-label="项目名称（可选）"
                className={inputClass}
                placeholder="留空用仓库名"
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
            </div>
            {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
            <DialogFooter>
              <DialogClose asChild>
                <Button type="button" variant="outline">取消</Button>
              </DialogClose>
              <Button type="submit" disabled={busy || !url.trim()}>{busy ? '提交中…' : '开始导入'}</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  )
}
