import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { previewAPI } from '@/services/api/previewAPI'
import type { PreviewState } from '@/services/api/types'
import { PreviewPanel } from './PreviewPanel'

vi.mock('@/services/api/previewAPI', () => ({
  previewAPI: { getPreview: vi.fn(), startPreview: vi.fn(), stopPreview: vi.fn() },
}))

const getPreview = vi.mocked(previewAPI.getPreview)
const startPreview = vi.mocked(previewAPI.startPreview)

const running: PreviewState = { status: 'running', port: 3000, url: '/preview/p1/', entry: '/', error: null }
const stopped: PreviewState = { status: 'stopped', port: 3000, url: '/preview/p1/', entry: '/', error: null }

beforeEach(() => {
  vi.clearAllMocks()
  getPreview.mockResolvedValue(running)
  startPreview.mockResolvedValue(running)
})

describe('预览面板', () => {
  it('服务已运行时显示 iframe，地址由后端下发', async () => {
    render(<PreviewPanel sessionId="p1" refreshKey={0} />)
    const frame = await screen.findByTitle('项目预览')
    expect(frame).toHaveAttribute('src', '/preview/p1/?__vcode_refresh=0')
    expect(screen.getByText('/preview/p1/')).toBeInTheDocument()
  })

  it('未启动时点按钮调用启动接口，成功后出现 iframe', async () => {
    getPreview.mockResolvedValue(stopped)
    render(<PreviewPanel sessionId="p1" refreshKey={0} />)
    fireEvent.click(await screen.findByRole('button', { name: '启动预览' }))
    await waitFor(() => expect(startPreview).toHaveBeenCalledWith('p1'))
    expect(await screen.findByTitle('项目预览')).toBeInTheDocument()
  })

  it('点刷新会换 iframe 的 src', async () => {
    render(<PreviewPanel sessionId="p1" refreshKey={0} />)
    const frame = await screen.findByTitle('项目预览')
    fireEvent.click(screen.getByRole('button', { name: '刷新预览' }))
    expect(frame).toHaveAttribute('src', '/preview/p1/?__vcode_refresh=1')
  })
})
