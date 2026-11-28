import { request } from './baseClient'
import type { Session } from './types'

/** 会话接口（路径与源码 sessionAPI 一致；sessionId 就是 projectId） */
export const sessionAPI = {
  /** threadId 不传取最近的线程；传 'new' 返回空草稿 */
  getSession: (sessionId: string, threadId?: string | null) =>
    request<Session>(`/api/sessions/${sessionId}`, { query: { threadId: threadId ?? undefined } }),

  deleteSession: (sessionId: string) => request<void>(`/api/sessions/${sessionId}`, { method: 'DELETE' }),

  cancelConversation: (conversationId: string) =>
    request<{ cancelled: boolean }>(`/api/conversations/${conversationId}/cancel`, { method: 'POST' }),

  /** 把某一轮的存档写回沙箱（覆盖同名文件，不清空目录） */
  restoreVersion: (sessionId: string, versionId: string) =>
    request<{ restoredFiles: number }>(`/api/sessions/${sessionId}/versions/${versionId}/restore`, { method: 'POST' }),
}
