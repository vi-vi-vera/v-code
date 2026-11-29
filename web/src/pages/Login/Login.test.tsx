import { render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { LoginPage } from './index'

afterEach(() => window.history.replaceState({}, '', '/'))

describe('登录页', () => {
  it('显示 GitHub 登录按钮与权限说明', () => {
    render(<LoginPage />)

    expect(screen.getByRole('button', { name: /用 GitHub 登录/ })).toBeInTheDocument()
    expect(screen.getByText(/只读取你的用户名和头像/)).toBeInTheDocument()
  })

  it('回调失败时提示重试', () => {
    window.history.replaceState({}, '', '/?auth_error=login_failed')

    render(<LoginPage />)

    expect(screen.getByText('登录没成功，请再试一次。')).toBeInTheDocument()
  })
})
