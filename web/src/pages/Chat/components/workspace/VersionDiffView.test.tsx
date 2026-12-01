import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { VersionDiffResult } from '@/services/api/types'
import { versionAPI } from '@/services/api/versionAPI'
import { VersionDiffView } from './VersionDiffView'

vi.mock('@monaco-editor/react', () => ({
  default: () => <div />,
  DiffEditor: ({ original, modified }: { original: string; modified: string }) => (
    <div aria-label="版本对照编辑器" data-original={original} data-modified={modified} />
  ),
}))

vi.mock('@/services/api/versionAPI', () => ({
  versionAPI: { listVersions: vi.fn(), getDiff: vi.fn() },
}))

const getDiff = vi.mocked(versionAPI.getDiff)

const file = (overrides: Partial<VersionDiffResult['files'][number]> = {}) => ({
  filePath: 'index.html',
  changeType: 'modified' as const,
  linesAdded: 1,
  linesDeleted: 1,
  isBinary: false,
  tooLarge: false,
  oldContent: null,
  newContent: null,
  ...overrides,
})

const indexResult = (files = [file()]): VersionDiffResult => ({
  source: 'database',
  mode: 'index',
  fromVersionId: null,
  files,
  stats: { filesChanged: files.length, insertions: 1, deletions: 1 },
})

beforeEach(() => {
  vi.clearAllMocks()
  getDiff.mockResolvedValue(indexResult())
})

describe('版本差异详情', () => {
  it('先拉轻量清单，点文件才请求正文', async () => {
    render(<VersionDiffView sessionId="p1" versionId="v1" title="改标题" onBack={() => {}} />)
    await waitFor(() => expect(getDiff).toHaveBeenCalledWith('p1', { to: 'v1' }))
    expect(screen.getByText('改标题')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /index\.html/ })).toBeInTheDocument()
    expect(getDiff).toHaveBeenCalledTimes(1)

    getDiff.mockResolvedValue({
      ...indexResult(),
      mode: 'file',
      files: [file({ oldContent: '<h1>one</h1>\n', newContent: '<h1>two</h1>\n' })],
    })
    fireEvent.click(screen.getByRole('button', { name: /index\.html/ }))
    await waitFor(() => expect(getDiff).toHaveBeenCalledWith('p1', { to: 'v1', filePath: 'index.html' }))
    const editor = await screen.findByLabelText('版本对照编辑器')
    expect(editor).toHaveAttribute('data-original', '<h1>one</h1>\n')
    expect(editor).toHaveAttribute('data-modified', '<h1>two</h1>\n')
  })

  it('二进制文件不发正文请求，只显示占位', async () => {
    getDiff.mockResolvedValue(indexResult([file({ isBinary: true })]))
    render(<VersionDiffView sessionId="p1" versionId="v1" title="" onBack={() => {}} />)
    fireEvent.click(await screen.findByRole('button', { name: /index\.html/ }))
    expect(await screen.findByText(/二进制文件/)).toBeInTheDocument()
    expect(getDiff).toHaveBeenCalledTimes(1)
  })

  it('这一轮没有变化时给出提示', async () => {
    getDiff.mockResolvedValue({
      ...indexResult([]),
      stats: { filesChanged: 0, insertions: 0, deletions: 0 },
    })
    render(<VersionDiffView sessionId="p1" versionId="v1" title="" onBack={() => {}} />)
    expect(await screen.findByText('这一轮没有文件变化')).toBeInTheDocument()
  })

  it('接口报错时显示原因', async () => {
    getDiff.mockRejectedValue(new Error('这轮没有可用的存档'))
    render(<VersionDiffView sessionId="p1" versionId="v1" title="" onBack={() => {}} />)
    expect(await screen.findByText('这轮没有可用的存档')).toBeInTheDocument()
  })

  it('点返回回到列表', async () => {
    const onBack = vi.fn()
    render(<VersionDiffView sessionId="p1" versionId="v1" title="" onBack={onBack} />)
    fireEvent.click(screen.getByRole('button', { name: '返回版本列表' }))
    expect(onBack).toHaveBeenCalled()
  })
})
