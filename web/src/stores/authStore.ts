import { create } from 'zustand'
import { authAPI } from '@/services/api/authAPI'
import type { AuthUser } from '@/services/api/types'

type AuthState = {
  user: AuthUser | null
  /** loading：启动还没查完；anonymous：显示登录页；authenticated：进入应用 */
  status: 'loading' | 'authenticated' | 'anonymous'
  load: () => Promise<void>
  logout: () => Promise<void>
}

export const useAuthStore = create<AuthState>((set) => ({
  user: null,
  status: 'loading',
  async load() {
    try {
      const { user } = await authAPI.getMe()
      set({ user, status: 'authenticated' })
    } catch {
      set({ user: null, status: 'anonymous' })
    }
  },
  async logout() {
    await authAPI.logout()
    set({ user: null, status: 'anonymous' })
  },
}))
