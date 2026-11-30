import { useChat } from '@ai-sdk/react'
import { DefaultChatTransport } from 'ai'
import { debounce } from 'lodash-es'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useSearchParams } from 'react-router'
import { agentAPI } from '@/services/api/agentAPI'
import { sessionAPI } from '@/services/api/sessionAPI'
import { UNAUTHORIZED_EVENT, type ChatMessage } from '@/services/api/types'
import { useSessionStore } from '@/stores/sessionStore'
import { reconcilePersistedMessages } from '@/utils/chatMessageReconciliation'
import { DRAFT_THREAD_ID, flattenConversationMessages } from '@/utils/tools'

const LOCKED_ERROR_MESSAGE = '项目里有一轮对话正在运行，请等它结束或先停止后再发送'
/** 刷新页面时上一轮还在跑：每隔这么久把账本里已落库的内容补回屏幕 */
const ACTIVE_STREAM_POLL_MS = 2000

/** 后端错误响应是 JSON（{code,status,message}），AI SDK 会把响应原文当作 Error.message，这里取出可读的 message */
function readableError(err: Error): string {
  try {
    const parsed = JSON.parse(err.message) as { message?: string }
    if (parsed?.message) return parsed.message
  } catch {
    // 不是 JSON，原样返回
  }
  return err.message
}

/**
 * 聊天核心 hook（对应源码 hooks/useAgent.ts）。
 *
 * 和源码一致的约定：
 * - useChat 的 id 是 `sessionId;threadId`，切换项目或线程时 id 变化，AI SDK 会新建一个 Chat 实例
 * - 发送时只发最后一条消息的文字（prompt），上下文由后端按线程维护
 * - 发送防抖 3 秒（leading）：连续点击只发第一次
 * - 停止：先调后端取消接口，再断开本地的流
 * - 一轮正常结束（finishReason=stop）后重新拉取会话，用落库的消息替换流式拼出的消息
 * - 草稿线程（?threadId=new）结束后，把地址栏里的 new 换成后端返回的真实 threadId
 */
export function useAgent(sessionId: string) {
  const [searchParams, setSearchParams] = useSearchParams()
  const urlThreadId = searchParams.get('threadId')
  const { currentSession, isLoading: isSessionLoading, error: sessionError, setSession, refreshSession, setChatRunning } =
    useSessionStore()
  // 路由已经切到别的项目、新数据还没回来时，不展示旧项目的内容
  const session = currentSession?.sessionId === sessionId ? currentSession : null

  const chatId = useMemo(() => {
    const threadId = session?.currentThread?.threadId || urlThreadId || session?.activeThreadId || ''
    return [session?.sessionId ?? '', threadId].join(';')
  }, [session?.sessionId, session?.currentThread?.threadId, session?.activeThreadId, urlThreadId])

  const initialMessages = useMemo(() => flattenConversationMessages(session?.conversations), [session?.conversations])

  const [error, setError] = useState<string | null>(null)
  const lockedRef = useRef(false)
  useEffect(() => setError(null), [chatId])

  // 拦截 423：记下“项目忙”，onError 里给出友好提示（对应源码 customFetch）
  const customFetch = useCallback<typeof fetch>(async (input, init) => {
    const response = await fetch(input, { ...init, credentials: 'include' })
    lockedRef.current = response.status === 423
    if (response.status === 401) window.dispatchEvent(new Event(UNAUTHORIZED_EVENT))
    return response
  }, [])

  const {
    messages,
    sendMessage: sendChatMessage,
    setMessages,
    status,
    stop: stopLocalStream,
    error: chatError,
  } = useChat<ChatMessage>({
    id: chatId,
    messages: initialMessages,
    transport: new DefaultChatTransport({
      api: agentAPI.getChatUrl(),
      fetch: customFetch,
      // 请求体字段与源码一致（本步只用到 sessionId / threadId / prompt）
      prepareSendMessagesRequest: ({ messages: all, id }) => {
        setError(null)
        const [targetSessionId, threadId] = id.split(';')
        const last = all[all.length - 1]
        const prompt = (last?.parts ?? []).flatMap((p) => (p.type === 'text' ? [p.text] : [])).join('\n')
        return { body: { sessionId: targetSessionId, prompt, ...(threadId ? { threadId } : {}) } }
      },
    }),
    onFinish: ({ message, finishReason }) => {
      if (finishReason !== 'stop') return
      const finishedThreadId = message.metadata?.threadId ?? null
      const current = useSessionStore.getState().currentSession
      const targetThreadId =
        finishedThreadId || current?.currentThread?.threadId || (urlThreadId !== DRAFT_THREAD_ID ? urlThreadId : null)
      void refreshSession(targetThreadId).then((refreshed) => {
        if (!refreshed || refreshed.sessionId !== sessionId) return
        setMessages(reconcilePersistedMessages(messagesRef.current, flattenConversationMessages(refreshed.conversations)))
        if (finishedThreadId && searchParams.get('threadId') === DRAFT_THREAD_ID) {
          setSearchParams(
            (prev) => {
              prev.set('threadId', finishedThreadId)
              return prev
            },
            { replace: true },
          )
        }
      })
    },
    onError: (err) => {
      setError(lockedRef.current ? LOCKED_ERROR_MESSAGE : readableError(err))
    },
  })

  const messagesRef = useRef(messages)
  messagesRef.current = messages
  const setMessagesRef = useRef(setMessages)
  setMessagesRef.current = setMessages

  /**
   * 进入聊天页或切换线程（地址栏 threadId 变化）时加载。
   * useChat 只在 id 变化时把 messages 当初始值，而落库数据比 chatId 变化晚到，
   * 所以加载完成后要显式把新线程的落库消息同步进去，否则界面会停在上一个线程（例如新对话草稿）。
   */
  useEffect(() => {
    const loaded = useSessionStore.getState().currentSession
    const alreadyLoaded =
      loaded?.sessionId === sessionId && urlThreadId !== null && (loaded.currentThread?.threadId ?? DRAFT_THREAD_ID) === urlThreadId
    if (alreadyLoaded) return
    void setSession(sessionId, urlThreadId).then((next) => {
      if (!next || next.sessionId !== sessionId) return
      setMessagesRef.current(flattenConversationMessages(next.conversations))
    })
  }, [sessionId, urlThreadId, setSession])

  const isLocalRunning = status === 'submitted' || status === 'streaming'
  const isLocalRunningRef = useRef(isLocalRunning)
  isLocalRunningRef.current = isLocalRunning
  const hasActiveStream = session?.streamStatus.hasActiveStream ?? false
  const isRunning = isLocalRunning || hasActiveStream

  useEffect(() => setChatRunning(isRunning), [isRunning, setChatRunning])

  // 刷新页面时上一轮还在跑：先显示已落库的部分内容，再每 2 秒把增量补回来。
  // 用 reconcile 保留本地消息 id，避免整块替换导致消息重新挂载、界面闪烁
  useEffect(() => {
    if (!hasActiveStream || isLocalRunning) return
    const timer = setInterval(() => {
      void refreshSession().then((refreshed) => {
        if (!refreshed || isLocalRunningRef.current) return
        setMessagesRef.current(reconcilePersistedMessages(messagesRef.current, flattenConversationMessages(refreshed.conversations)))
      })
    }, ACTIVE_STREAM_POLL_MS)
    return () => clearInterval(timer)
  }, [hasActiveStream, isLocalRunning, refreshSession])

  // 一轮从「运行中」变成「已结束」时，再拉一次做最终回填（结束那一刻的落库内容可能还没被轮询到）
  const hadActiveStreamRef = useRef(hasActiveStream)
  useEffect(() => {
    if (hadActiveStreamRef.current && !hasActiveStream && !isLocalRunning) {
      void refreshSession().then((refreshed) => {
        if (!refreshed) return
        setMessagesRef.current(reconcilePersistedMessages(messagesRef.current, flattenConversationMessages(refreshed.conversations)))
      })
    }
    hadActiveStreamRef.current = hasActiveStream
  }, [hasActiveStream, isLocalRunning, refreshSession])

  // 发送防抖：3 秒内只认第一次（与源码一致）
  const sendMessage = useMemo(
    () => debounce((text: string) => void sendChatMessage({ text }), 3000, { leading: true, trailing: false }),
    [sendChatMessage],
  )
  useEffect(() => () => sendMessage.cancel(), [sendMessage])

  const sendMessageImmediate = useCallback((text: string) => sendChatMessage({ text }), [sendChatMessage])

  const stop = useCallback(async () => {
    const streamStatus = useSessionStore.getState().currentSession?.streamStatus
    const last = messagesRef.current[messagesRef.current.length - 1]
    const conversationId = streamStatus?.hasActiveStream ? streamStatus.conversationId : last?.metadata?.conversationId
    try {
      if (conversationId) await sessionAPI.cancelConversation(conversationId)
    } catch (err) {
      console.error('[useAgent] cancel failed', err)
    }
    await stopLocalStream()

    // 草稿线程被中途停止时收不到 finish（拿不到 threadId），这里取最近的线程（就是刚建的那个）把地址栏的 new 换掉，
    // 否则下一次发送还会带 new，又建出一个新线程
    if (urlThreadId === DRAFT_THREAD_ID) {
      const refreshed = await refreshSession(null)
      if (refreshed?.activeThreadId) {
        setSearchParams(
          (prev) => {
            prev.set('threadId', refreshed.activeThreadId!)
            return prev
          },
          { replace: true },
        )
      }
    } else if (streamStatus?.hasActiveStream) {
      void refreshSession()
    }
  }, [refreshSession, setSearchParams, stopLocalStream, urlThreadId])

  const loadingText = messages[messages.length - 1]?.role === 'assistant' ? '生成中…' : '思考中…'

  return {
    session,
    isSessionLoading: isSessionLoading || (!session && !sessionError),
    sessionError,
    messages,
    status,
    isRunning,
    loadingText,
    error: error ?? (chatError ? readableError(chatError) : null),
    sendMessage,
    sendMessageImmediate,
    stop,
  }
}
