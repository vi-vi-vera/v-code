import { useEffect, useState } from 'react'
import { Link, useNavigate } from 'react-router'
import { toast } from 'sonner'
import { projectAPI } from '@/services/api/projectAPI'
import type { ProjectSummary } from '@/services/api/types'
import { ChatInput } from '../Chat/components/chat-input/ChatInput'

const RECENT_LIMIT = 6

/**
 * 首页（对应源码 pages/Homepage）：输入一句话 → 新建项目（prompt 交给后端保存）→ 跳到聊天页，由聊天页自动发出。
 * 源码首页还有附件、Git 导入、模型选择、“我参与的”等，这里不做。
 */
export function HomePage() {
  const navigate = useNavigate()
  const [recent, setRecent] = useState<ProjectSummary[]>([])

  useEffect(() => {
    projectAPI
      .listProjects({ limit: RECENT_LIMIT })
      .then((res) => setRecent(res.projects))
      .catch(() => setRecent([]))
  }, [])

  const handleSubmit = async (prompt: string) => {
    try {
      const { project } = await projectAPI.createProject({ prompt })
      navigate(`/code/${project.sessionId}`)
      return true
    } catch (err) {
      toast.error(`创建项目失败：${err instanceof Error ? err.message : String(err)}`)
      return false
    }
  }

  return (
    <main className="mx-auto flex min-h-dvh max-w-2xl flex-col px-4 pt-[18vh]">
      <h1 className="text-center text-3xl font-semibold tracking-tight">v-code</h1>
      <p className="mt-2 text-center text-sm text-muted-foreground">说说你想做什么，AI 在沙箱里帮你写代码</p>
      <ChatInput className="mt-8" onSubmit={handleSubmit} placeholder="例如：做一个待办清单网页（Enter 发送）" autoFocus />

      <section className="mt-12">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-sm font-medium text-muted-foreground">最近项目</h2>
          <Link to="/projects" className="text-sm text-muted-foreground hover:text-foreground">
            全部项目 →
          </Link>
        </div>
        {recent.length === 0 ? (
          <p className="text-sm text-muted-foreground">还没有项目</p>
        ) : (
          <ul className="grid gap-2 sm:grid-cols-2">
            {recent.map((p) => (
              <li key={p.projectId}>
                <Link to={`/code/${p.sessionId}`} className="block truncate rounded-md border px-3 py-2 text-sm hover:bg-accent">
                  {p.name}
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>
    </main>
  )
}
