import { useEffect } from 'react'
import { useParams } from 'react-router'
import { useSessionStore } from '@/stores/sessionStore'
import { ChatPanel } from './components/chat-panel/ChatPanel'
import { Header } from './components/header/Header'

/**
 * 聊天页 /code/:id（对应源码 pages/Chat/index.tsx）。
 * 源码右侧还有工作区面板（预览、文件树、Git 等），属于后续步骤，这里只有顶栏 + 聊天区。
 */
export function ChatPage() {
  const { id = '' } = useParams()
  const resetSession = useSessionStore((s) => s.resetSession)

  // 离开聊天页时清空当前项目，避免下次进入别的项目时先闪一下旧内容
  useEffect(() => () => resetSession(), [resetSession])

  return (
    <div className="flex h-dvh flex-col">
      <Header />
      {/* key：换项目时整块重建，useAgent 里的状态（错误提示、去重标记等）随之清空 */}
      <ChatPanel key={id} sessionId={id} />
    </div>
  )
}
