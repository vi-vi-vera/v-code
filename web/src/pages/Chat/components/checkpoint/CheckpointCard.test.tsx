import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { sessionAPI } from '@/services/api/sessionAPI'
import type { Checkpoint } from '@/services/api/types'
import { VERSION_RESTORED_EVENT, VIEW_VERSION_DIFF_EVENT } from '@/utils/versionEvents'
import { CheckpointCard } from './CheckpointCard'

const ready: Checkpoint = {
  versionId: 'v1',
  durationMs: 65000,
  filesCount: 2,
  totalSize: 1024,
  status: 'ready',
  failureReason: null,
}

afterEach(() => vi.restoreAllMocks())

describe('CheckpointCard', () => {
  it('显示本轮耗时与文件数', () => {
    render(<CheckpointCard checkpoint={ready} sessionId="s1" />)
    expect(screen.getByLabelText('本轮耗时')).toHaveTextContent('1m5s')
    expect(screen.getByText('2 个文件')).toBeInTheDocument()
    expect(screen.getByLabelText('恢复到此处')).toBeInTheDocument()
  })

  it('必须二次确认才调用恢复接口', async () => {
    const spy = vi.spyOn(sessionAPI, 'restoreVersion').mockResolvedValue({ restoredFiles: 2 })
    render(<CheckpointCard checkpoint={ready} sessionId="s1" />)

    fireEvent.click(screen.getByLabelText('恢复到此处'))
    const confirm = await screen.findByRole('button', { name: '确认恢复' })
    expect(spy).not.toHaveBeenCalled()

    fireEvent.click(confirm)
    await waitFor(() => expect(spy).toHaveBeenCalledWith('s1', 'v1'))
  })

  it('点查看改动广播要展开的版本号', () => {
    const listener = vi.fn()
    window.addEventListener(VIEW_VERSION_DIFF_EVENT, listener)
    render(<CheckpointCard checkpoint={ready} sessionId="s1" />)
    fireEvent.click(screen.getByLabelText('查看改动'))
    expect(listener).toHaveBeenCalledTimes(1)
    expect((listener.mock.calls[0]![0] as CustomEvent<string>).detail).toBe('v1')
    window.removeEventListener(VIEW_VERSION_DIFF_EVENT, listener)
  })

  it('恢复成功后广播刷新事件', async () => {
    vi.spyOn(sessionAPI, 'restoreVersion').mockResolvedValue({ restoredFiles: 2 })
    const listener = vi.fn()
    window.addEventListener(VERSION_RESTORED_EVENT, listener)
    render(<CheckpointCard checkpoint={ready} sessionId="s1" />)
    fireEvent.click(screen.getByLabelText('恢复到此处'))
    fireEvent.click(await screen.findByRole('button', { name: '确认恢复' }))
    await waitFor(() => expect(listener).toHaveBeenCalled())
    window.removeEventListener(VERSION_RESTORED_EVENT, listener)
  })

  it('存档失败时说明原因且不提供恢复按钮', () => {
    render(<CheckpointCard checkpoint={{ ...ready, status: 'failed', failureReason: '打包超时' }} sessionId="s1" />)
    expect(screen.getByText('存档失败')).toBeInTheDocument()
    expect(screen.getByText('打包超时')).toBeInTheDocument()
    expect(screen.queryByLabelText('恢复到此处')).not.toBeInTheDocument()
  })
})
