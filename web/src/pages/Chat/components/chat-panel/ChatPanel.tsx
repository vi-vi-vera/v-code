import { Brain } from 'lucide-react'
import { useEffect, useMemo, useRef } from 'react'
import { Conversation, ConversationContent, ConversationScrollButton } from '@/components/ai-elements/conversation'
import { Message } from '@/components/ai-elements/message'
import { Shimmer } from '@/components/ai-elements/shimmer'
import { useAgent } from '@/hooks/useAgent'
import { ChatInput } from '../chat-input/ChatInput'
import { AssistantMessage } from '../message/AssistantMessage'
import { UserMessage } from '../message/UserMessage'

/** 聊天主区域：消息列表 + 加载提示 + 错误提示 + 输入框（对应源码 chat-panel/ChatPanel.tsx） */
export function ChatPanel({ sessionId }: { sessionId: string }) {
  const { session, isSessionLoading, sessionError, messages, status, isRunning, loadingText, error, sendMessage, sendMessageImmediate, stop } =
    useAgent(sessionId)

  // 首页输入的第一句话：新项目进来后自动发出（对应源码 ChatPanel 的 initUserMessage effect）。
  // 后端只在“项目还没有任何线程”时给 autoSend=true；前端再按项目去重一次，防止 StrictMode 下重复发送
  // 后端返回的每轮起止时间 → 本轮耗时；消息通过 metadata.conversationId 找到自己属于哪一轮
  const durations = useMemo(() => {
    const map = new Map<string, number>()
    for (const conversation of session?.conversations ?? []) {
      if (!conversation.finishedAt) continue
      const ms = Date.parse(conversation.finishedAt) - Date.parse(conversation.createdAt)
      if (ms > 0) map.set(conversation.conversationId, ms)
    }
    return map
  }, [session?.conversations])

  const processedInitRef = useRef<string | null>(null)
  useEffect(() => {
    if (!session || status !== 'ready' || processedInitRef.current === session.sessionId) return
    if (!session.initialPromptState.autoSend || !session.prompt || session.conversations.length > 0) return
    processedInitRef.current = session.sessionId
    void sendMessageImmediate(session.prompt)
  }, [session, status, sendMessageImmediate])

  if (sessionError && !session) {
    return <div className="flex flex-1 items-center justify-center text-sm text-destructive">加载失败：{sessionError}</div>
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <Conversation>
        <ConversationContent className="mx-auto w-full max-w-3xl">
          {isSessionLoading && <p className="py-10 text-center text-sm text-muted-foreground">加载中…</p>}
          {!isSessionLoading && messages.length === 0 && !isRunning && (
            <p className="py-10 text-center text-sm text-muted-foreground">发一条消息开始吧</p>
          )}
          {messages.map((message) => (
            <Message key={message.id} from={message.role}>
              {message.role === 'user' ? (
                <UserMessage message={message} />
              ) : (
                <AssistantMessage message={message} durationMs={durations.get(message.metadata?.conversationId ?? '')} />
              )}
            </Message>
          ))}
          {isRunning && (
            <Message from="assistant">
              <div className="flex items-center gap-1.5 text-sm">
                <Brain className="size-3.5 text-muted-foreground" />
                <Shimmer duration={1}>{loadingText}</Shimmer>
              </div>
            </Message>
          )}
        </ConversationContent>
        <ConversationScrollButton />
      </Conversation>

      <div className="mx-auto w-full max-w-3xl px-4 pb-4">
        {error && (
          <div role="alert" className="mb-2 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">
            {error}
          </div>
        )}
        <ChatInput
          isStreaming={isRunning}
          onStop={() => void stop()}
          onSubmit={(text) => sendMessage(text)}
          placeholder="继续对话…（Enter 发送，Shift+Enter 换行）"
          autoFocus
        />
      </div>
    </div>
  )
}
