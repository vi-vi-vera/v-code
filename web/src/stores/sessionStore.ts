import { create } from 'zustand'
import { sessionAPI } from '@/services/api/sessionAPI'
import type { Session } from '@/services/api/types'

/**
 * 当前打开的项目（session）及其线程、消息。对应源码 stores/sessionStore.ts 的核心部分。
 * 源码里的协作权限（isAllowOperation）、迁移、Git 协助等字段这里不需要。
 */
type SessionState = {
  currentSession: Session | null
  /** 当前请求的线程：null 表示没指定（后端取最近的线程），'new' 表示草稿 */
  requestedThreadId: string | null
  isLoading: boolean
  error: string | null
  /** 是否有一轮对话在跑（本地流式或后台轮询中），Header 据此禁用切换线程（对应源码 chatStatus） */
  isChatRunning: boolean
  setChatRunning: (running: boolean) => void
  /** 进入聊天页或切换线程时加载 */
  setSession: (sessionId: string, threadId: string | null) => Promise<Session | null>
  /** 重新拉取当前项目；threadId 不传时沿用当前请求的线程 */
  refreshSession: (threadId?: string | null) => Promise<Session | null>
  resetSession: () => void
}

/** 防止旧请求晚回来覆盖新数据（例如快速切换线程） */
let loadSeq = 0

export const useSessionStore = create<SessionState>((set, get) => ({
  currentSession: null,
  requestedThreadId: null,
  isLoading: false,
  error: null,
  isChatRunning: false,

  setChatRunning(running) {
    set({ isChatRunning: running })
  },
  async setSession(sessionId, threadId) {
    const seq = ++loadSeq
    const sameSession = get().currentSession?.sessionId === sessionId
    set({ isLoading: !sameSession, error: null, requestedThreadId: threadId })
    try {
      const session = await sessionAPI.getSession(sessionId, threadId)
      if (seq !== loadSeq) return null
      set({ currentSession: session, isLoading: false })
      return session
    } catch (err) {
      if (seq !== loadSeq) return null
      set({ isLoading: false, error: err instanceof Error ? err.message : String(err) })
      return null
    }
  },

  async refreshSession(threadId) {
    const { currentSession, requestedThreadId } = get()
    if (!currentSession) return null
    const seq = ++loadSeq
    const target = threadId === undefined ? requestedThreadId : threadId
    try {
      const session = await sessionAPI.getSession(currentSession.sessionId, target)
      if (seq !== loadSeq) return null
      set({ currentSession: session, requestedThreadId: target })
      return session
    } catch {
      return null
    }
  },

  resetSession() {
    loadSeq++
    set({ currentSession: null, requestedThreadId: null, isLoading: false, error: null, isChatRunning: false })
  },
}))
