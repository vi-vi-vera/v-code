import { useEffect, useRef, useState } from 'react'
import { useParams } from 'react-router'
import { useSessionStore } from '@/stores/sessionStore'
import { ChatPanel } from './components/chat-panel/ChatPanel'
import { Header } from './components/header/Header'
import { ResizeHandle } from './components/workspace/ResizeHandle'
import { WorkspacePanel } from './components/workspace/WorkspacePanel'

const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), Math.max(min, max))
const HANDLE_WIDTH = 1
const MIN_CHAT_WIDTH = 380
const MIN_WORKSPACE_WIDTH = 420
const MIN_TREE_WIDTH = 140
const MIN_EDITOR_WIDTH = 260

/**
 * 聊天页 /code/:id（对应源码 pages/Chat/index.tsx）：顶栏 + 左侧聊天 + 右侧工作区。
 * 两条分隔条分别调整「聊天区 ↔ 工作区」和「文件树 ↔ 编辑器」的宽度。
 * 工作区默认占大半屏，避免聊天区在宽屏上拉得太宽。
 */
export function ChatPage() {
  const { id = '' } = useParams()
  const resetSession = useSessionStore((s) => s.resetSession)
  const rowRef = useRef<HTMLDivElement>(null)
  const [workspaceWidth, setWorkspaceWidth] = useState(() =>
    clamp(Math.round(window.innerWidth * 0.58), MIN_WORKSPACE_WIDTH, 1200),
  )
  const [treeWidth, setTreeWidth] = useState(220)

  // 工作区最多占「这一行的实际宽度 - 聊天区最小宽度 - 分隔条」，不用 window.innerWidth（可能有滚动条/缩放）
  const maxWorkspaceWidth = () => (rowRef.current?.clientWidth || window.innerWidth) - MIN_CHAT_WIDTH - HANDLE_WIDTH

  // 离开聊天页时清空当前项目，避免下次进入别的项目时先闪一下旧内容
  useEffect(() => () => resetSession(), [resetSession])

  // 窗口变窄时把工作区收回来，避免两块加起来超过屏幕
  useEffect(() => {
    const onResize = () => setWorkspaceWidth((width) => clamp(width, MIN_WORKSPACE_WIDTH, maxWorkspaceWidth()))
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  return (
    <div className="flex h-dvh flex-col overflow-x-hidden">
      <Header />
      <div ref={rowRef} className="flex min-h-0 min-w-0 flex-1 overflow-hidden">
        {/* key：换项目时整块重建，useAgent 里的状态（错误提示、去重标记等）随之清空 */}
        <ChatPanel key={id} sessionId={id} />
        <ResizeHandle
          className="hidden lg:block"
          label="调整聊天区与工作区宽度"
          onDrag={(delta) => setWorkspaceWidth((width) => clamp(width - delta, MIN_WORKSPACE_WIDTH, maxWorkspaceWidth()))}
        />
        <WorkspacePanel
          sessionId={id}
          width={workspaceWidth}
          treeWidth={treeWidth}
          onTreeResize={(delta) =>
            setTreeWidth((width) => clamp(width + delta, MIN_TREE_WIDTH, workspaceWidth - MIN_EDITOR_WIDTH - HANDLE_WIDTH))
          }
        />
      </div>
    </div>
  )
}
