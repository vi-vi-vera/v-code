import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { sessionAPI } from '@/services/api/sessionAPI'
import type { VersionInfo } from '@/services/api/types'
import { versionAPI } from '@/services/api/versionAPI'
import { VERSION_RESTORED_EVENT } from '@/utils/versionEvents'
import { VersionHistoryPanel } from './VersionHistoryPanel'

vi.mock('@monaco-editor/react', () => ({
  default: () => <div />,
  DiffEditor: ({ original, modified }: { original: string; modified: string }) => (
    <div aria-label="版本对照编辑器" data-original={original} data-modified={modified} />
  ),
}))

vi.mock('@/services/api/versionAPI', () => ({
  versionAPI: { listVersions: vi.fn(), getDiff: vi.fn() },
}))

const version = (overrides: Partial<VersionInfo> = {}): VersionInfo => ({
  versionId: 'v1',
  conversationId: 'c1',
  parentVersionId: null,
  status: 'ready',
  filesCount: 2,
  totalSize: 100,
  durationMs: 65000,
  diffReady: true,
  failureReason: null,
  createdAt: '2026-12-01T02:00:00.000Z',
  title: '帮我建个页面',
  ...overrides,
})

const listVersions = vi.mocked(versionAPI.listVersions)
const getDiff = vi.mocked(versionAPI.getDiff)

beforeEach(() => {
  vi.clearAllMocks()
  listVersions.mockResolvedValue({ versions: [version()] })
  getDiff.mockResolvedValue({
    source: 'database',
    mode: 'index',
    fromVersionId: null,
    files: [
      {
        filePath: 'index.html',
        changeType: 'added',
        linesAdded: 1,
        linesDeleted: 0,
        isBinary: false,
        tooLarge: false,
        oldContent: null,
        newContent: null,
      },
    ],
    stats: { filesChanged: 1, insertions: 1, deletions: 0 },
  })
})

describe('版本历史面板', () => {
  it('按倒序列出版本，显示标题、文件数与耗时', async () => {
    // 后端按时间倒序返回：第一条是最新一轮（v2），最后一条是最早的 v1
    listVersions.mockResolvedValue({ versions: [version({ versionId: 'v2', title: '改标题', durationMs: 2000 }), version()] })
    render(<VersionHistoryPanel sessionId="p1" focusVersion={null} />)
    expect(await screen.findByText(/v2 改标题/)).toBeInTheDocument()
    expect(screen.getByText(/v1 帮我建个页面/)).toBeInTheDocument()
    expect(screen.getByText(/1m5s/)).toBeInTheDocument()
  })

  it('没有版本时给出提示', async () => {
    listVersions.mockResolvedValue({ versions: [] })
    render(<VersionHistoryPanel sessionId="p1" focusVersion={null} />)
    expect(await screen.findByText(/还没有版本/)).toBeInTheDocument()
  })

  it('存档失败的版本显示原因且不能查看改动或恢复', async () => {
    listVersions.mockResolvedValue({ versions: [version({ status: 'failed', failureReason: '打包超时' })] })
    render(<VersionHistoryPanel sessionId="p1" focusVersion={null} />)
    expect(await screen.findByText('打包超时')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '查看改动 v1' })).toBeDisabled()
    expect(screen.getByRole('button', { name: '恢复到 v1' })).toBeDisabled()
  })

  it('恢复必须二次确认，成功后广播刷新事件并重新拉列表', async () => {
    const restore = vi.spyOn(sessionAPI, 'restoreVersion').mockResolvedValue({ restoredFiles: 2 })
    const listener = vi.fn()
    window.addEventListener(VERSION_RESTORED_EVENT, listener)
    render(<VersionHistoryPanel sessionId="p1" focusVersion={null} />)

    fireEvent.click(await screen.findByRole('button', { name: '恢复到 v1' }))
    expect(await screen.findByRole('button', { name: '确认恢复' })).toBeInTheDocument()
    expect(restore).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: '确认恢复' }))
    await waitFor(() => expect(restore).toHaveBeenCalledWith('p1', 'v1'))
    await waitFor(() => expect(listener).toHaveBeenCalled())
    await waitFor(() => expect(listVersions.mock.calls.length).toBeGreaterThanOrEqual(2))
    window.removeEventListener(VERSION_RESTORED_EVENT, listener)
  })

  it('focusVersion 变化时直接展开对应版本', async () => {
    render(<VersionHistoryPanel sessionId="p1" focusVersion={{ versionId: 'v1', nonce: 1 }} />)
    await waitFor(() => expect(getDiff).toHaveBeenCalledWith('p1', { to: 'v1' }))
    expect(screen.getByRole('button', { name: '返回版本列表' })).toBeInTheDocument()
  })
})
