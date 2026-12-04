import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { gitAPI } from '@/services/api/gitAPI'
import type { ImportRepoResult } from '@/services/api/types'
import { GitImportDialog } from './GitImportDialog'

vi.mock('@/services/api/gitAPI', () => ({ gitAPI: { importRepo: vi.fn() } }))
const importRepo = vi.mocked(gitAPI.importRepo)

const result: ImportRepoResult = {
  project: {
    projectId: 'p1', sessionId: 'p1', name: 'Hello-World', isPinned: false,
    pinnedAt: null, createdAt: '2026-12-04T00:00:00.000Z', updatedAt: '2026-12-04T00:00:00.000Z',
  },
  jobId: 'j1',
  status: 'pending',
}

beforeEach(() => {
  vi.clearAllMocks()
  importRepo.mockResolvedValue(result)
})

describe('从 Git 导入', () => {
  it('填仓库地址后提交，成功后通知列表刷新', async () => {
    const onImported = vi.fn()
    render(<GitImportDialog onImported={onImported} />)
    fireEvent.click(screen.getByRole('button', { name: '从 Git 导入' }))
    fireEvent.change(await screen.findByLabelText('仓库地址'), { target: { value: 'https://github.com/octocat/Hello-World.git' } })
    fireEvent.click(screen.getByRole('button', { name: '开始导入' }))
    await waitFor(() => expect(importRepo).toHaveBeenCalledWith({ url: 'https://github.com/octocat/Hello-World.git' }))
    await waitFor(() => expect(onImported).toHaveBeenCalledWith(expect.objectContaining({ jobId: 'j1', status: 'pending' })))
  })

  it('分支与项目名可选，填了才带进请求', async () => {
    render(<GitImportDialog onImported={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: '从 Git 导入' }))
    fireEvent.change(await screen.findByLabelText('仓库地址'), { target: { value: 'https://github.com/a/b' } })
    fireEvent.change(screen.getByLabelText('分支（可选）'), { target: { value: 'main' } })
    fireEvent.change(screen.getByLabelText('项目名称（可选）'), { target: { value: '我的项目' } })
    fireEvent.click(screen.getByRole('button', { name: '开始导入' }))
    await waitFor(() =>
      expect(importRepo).toHaveBeenCalledWith({ url: 'https://github.com/a/b', branch: 'main', name: '我的项目' }),
    )
  })

  it('空地址不能提交，接口报错时显示原因', async () => {
    render(<GitImportDialog onImported={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: '从 Git 导入' }))
    expect(await screen.findByRole('button', { name: '开始导入' })).toBeDisabled()

    importRepo.mockRejectedValueOnce(new Error('仓库不存在'))
    fireEvent.change(screen.getByLabelText('仓库地址'), { target: { value: 'https://github.com/a/b' } })
    fireEvent.click(screen.getByRole('button', { name: '开始导入' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('仓库不存在')
  })
})
