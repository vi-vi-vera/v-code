import { render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { App } from './App'
import { request } from './services/api/baseClient'
import { UNAUTHORIZED_EVENT } from './services/api/types'
import { useAuthStore } from './stores/authStore'

const ok = (data: unknown) => Response.json({ code: 0, status: 'success', data })
const unauthorized = () => Response.json({ code: 1, status: 'error', message: '未登录' }, { status: 401 })

beforeEach(() => {
  useAuthStore.setState({ user: null, status: 'loading' })
  window.history.replaceState({}, '', '/')
})

describe('登录守卫', () => {
  it('未登录（/me 返回 401）时显示登录页', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) =>
        String(url).includes('/api/auth/me')
          ? unauthorized()
          : ok({ projects: [], count: 0, total: 0, limit: 6, offset: 0 }),
      ),
    )

    render(<App />)

    expect(await screen.findByRole('button', { name: /用 GitHub 登录/ })).toBeInTheDocument()
  })

  it('已登录时进入应用，不再显示登录按钮', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (String(url).includes('/api/auth/me')) return ok({ user: { id: 'u1', name: 'alice', avatarUrl: null } })
        return ok({ projects: [], count: 0, total: 0, limit: 6, offset: 0 })
      }),
    )

    render(<App />)

    await waitFor(() => expect(useAuthStore.getState().status).toBe('authenticated'))
    expect(screen.queryByRole('button', { name: /用 GitHub 登录/ })).toBeNull()
  })

  it('任意接口 401 会广播事件，让界面切回登录页', async () => {
    const spy = vi.fn()
    window.addEventListener(UNAUTHORIZED_EVENT, spy)
    vi.stubGlobal('fetch', vi.fn(async () => unauthorized()))

    await expect(request('/api/projects')).rejects.toThrow('未登录')

    expect(spy).toHaveBeenCalledOnce()
    window.removeEventListener(UNAUTHORIZED_EVENT, spy)
  })
})
