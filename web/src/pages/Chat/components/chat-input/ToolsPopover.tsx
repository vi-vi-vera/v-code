import { Blocks, Check, X } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { cn } from '@/lib/utils'
import { toolsAPI } from '@/services/api/toolsAPI'
import type { InstalledMcp, InstalledSkill, McpCatalogItem, SkillCatalogItem } from '@/services/api/types'
import { useToolsStore } from '@/stores/toolsStore'

/** 一个下拉列表就够：目录 + 已安装合并，点一下即安装/勾选，底部可加自定义连接器。 */
type Item = {
  key: string
  kind: 'mcp' | 'skill'
  catalogId?: string
  skillId?: string
  installationId: string | null
  name: string
  description: string
}

type Catalog = { mcps: McpCatalogItem[]; skills: SkillCatalogItem[] }
type Installed = { mcps: InstalledMcp[]; skills: InstalledSkill[] }

function mergeItems(catalog: Catalog, installed: Installed): Item[] {
  const items: Item[] = []
  for (const mcp of catalog.mcps) {
    const found = installed.mcps.find((row) => row.catalogId === mcp.catalogId || row.name === mcp.name)
    items.push({
      key: `mcp:${mcp.catalogId}`, kind: 'mcp', catalogId: mcp.catalogId,
      installationId: found?.installationId ?? null, name: mcp.name, description: mcp.description,
    })
  }
  for (const skill of catalog.skills) {
    const found = installed.skills.find((row) => row.skillId === skill.skillId)
    items.push({
      key: `skill:${skill.skillId}`, kind: 'skill', skillId: skill.skillId,
      installationId: found?.installationId ?? null, name: skill.name, description: skill.description,
    })
  }
  // 自定义 MCP 不在内置目录里，也要能勾/移除
  for (const mcp of installed.mcps) {
    if (items.some((item) => item.installationId === mcp.installationId)) continue
    items.push({
      key: `mcp:custom:${mcp.installationId}`, kind: 'mcp', installationId: mcp.installationId,
      name: mcp.name, description: `${mcp.command} ${mcp.args.join(' ')}`.trim(),
    })
  }
  return items
}

const COLORS = ['bg-orange-500', 'bg-violet-500', 'bg-emerald-500', 'bg-sky-500', 'bg-rose-500', 'bg-amber-500']
function colorOf(name: string) {
  let sum = 0
  for (const char of name) sum += char.charCodeAt(0)
  return COLORS[sum % COLORS.length]
}

const errorMessage = (err: unknown) => (err instanceof Error ? err.message : String(err))
const EMPTY_FORM = { name: '', command: 'node', args: '', env: '' }
const inputClass = 'w-full rounded-md border bg-background px-2 py-1 text-xs outline-none placeholder:text-muted-foreground'

export function ToolsPopover() {
  const [open, setOpen] = useState(false)
  const [items, setItems] = useState<Item[]>([])
  const [search, setSearch] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busyKey, setBusyKey] = useState<string | null>(null)
  const [showForm, setShowForm] = useState(false)
  const [form, setForm] = useState(EMPTY_FORM)
  /** 技能和连接器是两类东西，在同一个下拉里分两页，默认停在技能（贴近参考截图） */
  const [activeTab, setActiveTab] = useState<'skill' | 'mcp'>('skill')
  const selectedMcpIds = useToolsStore((state) => state.selectedMcpInstallationIds)
  const selectedSkillIds = useToolsStore((state) => state.selectedSkillIds)
  const count = selectedMcpIds.length + selectedSkillIds.length

  const load = async () => {
    const [catalog, installed] = await Promise.all([toolsAPI.catalog(), toolsAPI.installed()])
    setItems(mergeItems(catalog, installed))
  }

  const onOpenChange = (next: boolean) => {
    setOpen(next)
    setError(null)
    if (!next) {
      setShowForm(false)
      return
    }
    void load().catch((err) => setError(errorMessage(err)))
  }

  const switchTab = (tab: 'skill' | 'mcp') => {
    setActiveTab(tab)
    setShowForm(false)
    setError(null)
  }

  const pick = async (item: Item) => {
    setBusyKey(item.key)
    setError(null)
    try {
      if (!item.installationId) {
        let installedId: string
        if (item.kind === 'mcp') {
          const { mcp } = await toolsAPI.installMcp(item.catalogId!)
          installedId = mcp.installationId
        } else {
          const { skill } = await toolsAPI.installSkill(item.skillId!)
          installedId = skill.installationId
        }
        useToolsStore.getState().select(item.kind, installedId, item.name)
      } else {
        useToolsStore.getState().toggle(item.kind, item.installationId, item.name)
      }
      await load()
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusyKey(null)
    }
  }

  const remove = async (item: Item) => {
    if (!item.installationId) return
    setBusyKey(item.key)
    setError(null)
    try {
      if (item.kind === 'mcp') await toolsAPI.uninstallMcp(item.installationId)
      else await toolsAPI.uninstallSkill(item.installationId)
      useToolsStore.getState().remove(item.installationId)
      await load()
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusyKey(null)
    }
  }

  const submitCustom = async () => {
    if (!form.name.trim() || !form.command.trim()) {
      setError('请填写连接器名称和启动命令')
      return
    }
    const env: Record<string, string> = {}
    for (const line of form.env.split('\n')) {
      const trimmed = line.trim()
      if (!trimmed) continue
      const index = trimmed.indexOf('=')
      if (index <= 0) {
        setError('环境变量要写成 KEY=VALUE，每行一个')
        return
      }
      env[trimmed.slice(0, index)] = trimmed.slice(index + 1)
    }
    setError(null)
    try {
      const { mcp } = await toolsAPI.installCustomMcp({
        name: form.name.trim(),
        command: form.command.trim(),
        args: form.args.trim() ? form.args.trim().split(/\s+/) : [],
        env,
      })
      useToolsStore.getState().select('mcp', mcp.installationId, mcp.name)
      setForm(EMPTY_FORM)
      setShowForm(false)
      await load()
    } catch (err) {
      setError(errorMessage(err))
    }
  }

  const keyword = search.trim().toLowerCase()
  const visible = items.filter(
    (item) => item.kind === activeTab && `${item.name} ${item.description}`.toLowerCase().includes(keyword),
  )

  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>
        <Button type="button" variant="ghost" size="sm" aria-label="选择工具" className="gap-1.5">
          <Blocks className="size-3.5" />
          工具
          {count > 0 && <span className="rounded-full bg-primary px-1.5 text-xs text-primary-foreground">{count}</span>}
        </Button>
      </PopoverTrigger>
      <PopoverContent side="top" align="start" className="w-80 p-0">
        <div className="p-2">
          <input
            aria-label="搜索工具"
            className={inputClass}
            placeholder="搜索工具"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
        </div>
        <div className="flex gap-1 border-t px-2 py-1.5">
          <Button type="button" size="sm" variant={activeTab === 'skill' ? 'secondary' : 'ghost'} aria-label="切换到技能" onClick={() => switchTab('skill')}>
            技能
          </Button>
          <Button type="button" size="sm" variant={activeTab === 'mcp' ? 'secondary' : 'ghost'} aria-label="切换到连接器" onClick={() => switchTab('mcp')}>
            连接器
          </Button>
        </div>
        <ul className="max-h-72 overflow-y-auto border-t">
          {visible.map((item) => {
            const selected = !!item.installationId &&
              (item.kind === 'mcp' ? selectedMcpIds : selectedSkillIds).includes(item.installationId)
            return (
              <li key={item.key} className="flex items-center gap-1 border-b px-2 py-1.5">
                <button
                  type="button"
                  aria-label={`选择${item.name}`}
                  disabled={busyKey === item.key}
                  className="flex min-w-0 flex-1 items-center gap-2 rounded-sm text-left hover:bg-accent disabled:opacity-50"
                  onClick={() => void pick(item)}
                >
                  <span className={cn('flex size-6 shrink-0 items-center justify-center rounded-full text-xs font-medium text-white', colorOf(item.name))}>
                    {item.name.charAt(0).toUpperCase()}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-xs font-medium">
                      {item.name}
                      {!item.installationId && <span className="ml-1 font-normal text-muted-foreground">未安装</span>}
                    </span>
                    <span className="block truncate text-xs text-muted-foreground">{item.description}</span>
                  </span>
                  {selected && <Check className="size-3.5 shrink-0 text-emerald-600" />}
                </button>
                {item.installationId && (
                  <button
                    type="button"
                    aria-label={`移除${item.name}`}
                    disabled={busyKey === item.key}
                    className="shrink-0 rounded-sm p-1 text-muted-foreground hover:bg-accent hover:text-destructive disabled:opacity-50"
                    onClick={() => void remove(item)}
                  >
                    <X className="size-3.5" />
                  </button>
                )}
              </li>
            )
          })}
          {visible.length === 0 && (
            <li className="p-3 text-center text-xs text-muted-foreground">
              没有匹配的{activeTab === 'skill' ? '技能' : '连接器'}
            </li>
          )}
        </ul>
        {error && <p role="alert" className="border-t px-3 py-1.5 text-xs text-destructive">{error}</p>}
        {activeTab === 'mcp' && (showForm ? (
          <form
            className="space-y-1.5 border-t p-2"
            onSubmit={(event: FormEvent) => {
              event.preventDefault()
              void submitCustom()
            }}
          >
            <input aria-label="连接器名称" className={inputClass} placeholder="名称" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
            <input aria-label="启动命令" className={inputClass} placeholder="命令，例如 npx" value={form.command} onChange={(e) => setForm({ ...form, command: e.target.value })} />
            <input aria-label="参数" className={inputClass} placeholder="参数，空格分隔" value={form.args} onChange={(e) => setForm({ ...form, args: e.target.value })} />
            <textarea aria-label="环境变量" className={cn(inputClass, 'resize-none')} rows={2} placeholder="环境变量，每行 KEY=VALUE" value={form.env} onChange={(e) => setForm({ ...form, env: e.target.value })} />
            <div className="flex gap-2">
              <Button type="submit" size="sm">添加</Button>
              <Button type="button" size="sm" variant="ghost" onClick={() => setShowForm(false)}>取消</Button>
            </div>
          </form>
        ) : (
          <button type="button" className="w-full border-t px-3 py-2 text-left text-xs text-muted-foreground hover:bg-accent" onClick={() => setShowForm(true)}>
            添加自定义连接器
          </button>
        ))}
      </PopoverContent>
    </Popover>
  )
}
