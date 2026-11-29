import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { UserMenu } from './UserMenu'
import { useAuthStore } from '@/stores/authStore'

beforeEach(() => {
  useAuthStore.setState({ user: { id: 'u1', name: 'alice', avatarUrl: null }, status: 'authenticated' })
})

describe('用户菜单', () => {
  it('显示用户名，退出后清空登录状态', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ code: 0, status: 'success', data: { loggedOut: true } })))

    render(<UserMenu />)

    expect(screen.getByText('alice')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '退出登录' }))
    await waitFor(() => expect(useAuthStore.getState().status).toBe('anonymous'))
  })
})
