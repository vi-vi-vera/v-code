import { request } from './baseClient'
import type { AuthUser } from './types'

/** 登录入口是浏览器跳转（不是 fetch），回调由后端处理完再跳回页面 */
export const LOGIN_URL = '/api/auth/github'

export const authAPI = {
  getMe: () => request<{ user: AuthUser }>('/api/auth/me'),
  logout: () => request<{ loggedOut: boolean }>('/api/auth/logout', { method: 'POST' }),
}
