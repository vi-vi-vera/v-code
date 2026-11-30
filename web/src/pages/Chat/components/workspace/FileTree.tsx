import { ChevronDown, ChevronRight, File as FileIcon, Folder, FolderOpen } from 'lucide-react'
import { useMemo, useState } from 'react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import type { WorkspaceFile } from '@/services/api/types'

/**
 * 后端返回的是平铺的文件路径，目录结构在前端拼出来（与源码 buildTreeData 一致）。
 * 目录默认全部展开，点目录名可折叠。
 */

type TreeNode = { name: string; path: string; size?: number; children?: Map<string, TreeNode> }

function compare(a: TreeNode, b: TreeNode) {
  const aDir = !!a.children
  const bDir = !!b.children
  if (aDir !== bDir) return aDir ? -1 : 1
  return a.name.localeCompare(b.name)
}

function buildTree(files: WorkspaceFile[]) {
  const root: TreeNode = { name: '', path: '', children: new Map() }
  for (const file of files) {
    const parts = file.path.split('/')
    let node = root
    for (let i = 0; i < parts.length; i++) {
      const name = parts[i]!
      const isLast = i === parts.length - 1
      const childPath = parts.slice(0, i + 1).join('/')
      let child = node.children!.get(name)
      if (!child) {
        child = isLast ? { name, path: childPath, size: file.size } : { name, path: childPath, children: new Map() }
        node.children!.set(name, child)
      }
      node = child
    }
  }
  return [...root.children!.values()].sort(compare)
}

type Props = {
  files: WorkspaceFile[]
  selected: string | null
  onSelect: (path: string) => void
}

export function FileTree({ files, selected, onSelect }: Props) {
  const tree = useMemo(() => buildTree(files), [files])
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set())
  const toggle = (path: string) =>
    setCollapsed((prev) => {
      const next = new Set(prev)
      if (next.has(path)) next.delete(path)
      else next.add(path)
      return next
    })

  return (
    <div className="h-full overflow-y-auto py-1 text-xs">
      {files.length === 0 && <p className="px-3 py-4 text-center text-muted-foreground">还没有文件，先让 AI 生成项目吧</p>}
      {tree.map((node) => (
        <TreeItem
          key={node.path}
          node={node}
          depth={0}
          selected={selected}
          onSelect={onSelect}
          collapsed={collapsed}
          onToggle={toggle}
        />
      ))}
    </div>
  )
}

type ItemProps = {
  node: TreeNode
  depth: number
  selected: string | null
  onSelect: (path: string) => void
  collapsed: Set<string>
  onToggle: (path: string) => void
}

function TreeItem({ node, depth, selected, onSelect, collapsed, onToggle }: ItemProps) {
  const isDir = !!node.children
  const open = !collapsed.has(node.path)
  const Icon = isDir ? (open ? FolderOpen : Folder) : FileIcon

  return (
    <>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className={cn('w-full justify-start gap-1 rounded-none px-2 font-normal', selected === node.path && 'bg-accent font-medium')}
        style={{ paddingLeft: 8 + depth * 12 }}
        onClick={() => (isDir ? onToggle(node.path) : onSelect(node.path))}
      >
        {isDir ? (
          open ? <ChevronDown className="size-3 shrink-0" /> : <ChevronRight className="size-3 shrink-0" />
        ) : (
          <span className="w-3 shrink-0" />
        )}
        <Icon className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="truncate">{node.name}</span>
      </Button>
      {isDir && open && [...node.children!.values()].sort(compare).map((child) => (
        <TreeItem
          key={child.path}
          node={child}
          depth={depth + 1}
          selected={selected}
          onSelect={onSelect}
          collapsed={collapsed}
          onToggle={onToggle}
        />
      ))}
    </>
  )
}
