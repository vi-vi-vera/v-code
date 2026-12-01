import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { deployAPI } from '@/services/api/deployAPI'
import { fileAPI } from '@/services/api/fileAPI'
import { versionAPI } from '@/services/api/versionAPI'
import { useSessionStore } from '@/stores/sessionStore'
import { requestVersionDiff } from '@/utils/versionEvents'
import { WorkspacePanel } from './WorkspacePanel'

// jsdom 里不加载真正的 Monaco，用普通元素代替编辑器与对照编辑器
vi.mock('@monaco-editor/react', () => ({
  default: ({ value, onChange }: { value: string; onChange: (next?: string) => void }) => (
    <textarea aria-label="代码编辑器" value={value} onChange={(e) => onChange(e.target.value)} />
  ),
  DiffEditor: ({ original, modified }: { original: string; modified: string }) => (
    <div aria-label="版本对照编辑器" data-original={original} data-modified={modified} />
  ),
}))

vi.mock('@/services/api/fileAPI', () => ({
  fileAPI: { listFiles: vi.fn(), readFile: vi.fn(), syncFiles: vi.fn() },
}))

vi.mock('@/services/api/previewAPI', () => ({
  previewAPI: {
    getPreview: vi.fn(),
    startPreview: vi.fn(async () => ({ status: 'running', port: 3000, url: '/preview/p1/', entry: '/', error: null })),
    stopPreview: vi.fn(),
  },
}))

vi.mock('@/services/api/versionAPI', () => ({
  versionAPI: { listVersions: vi.fn(), getDiff: vi.fn() },
}))

vi.mock('@/services/api/deployAPI', () => ({
  deployAPI: { publish: vi.fn(), listDeployments: vi.fn(), getStatus: vi.fn(), offline: vi.fn() },
}))

const listFiles = vi.mocked(fileAPI.listFiles)
const readFile = vi.mocked(fileAPI.readFile)
const syncFiles = vi.mocked(fileAPI.syncFiles)
const listVersions = vi.mocked(versionAPI.listVersions)
const getDiff = vi.mocked(versionAPI.getDiff)

const versionRows = [
  {
    versionId: 'v1',
    conversationId: 'c1',
    parentVersionId: null,
    status: 'ready' as const,
    filesCount: 2,
    totalSize: 100,
    durationMs: 1000,
    diffReady: true,
    failureReason: null,
    createdAt: '2026-12-01T02:00:00.000Z',
    title: '帮我建个页面',
  },
]
const diffIndex = {
  source: 'database' as const,
  mode: 'index' as const,
  fromVersionId: null,
  files: [
    {
      filePath: 'index.html',
      changeType: 'added' as const,
      linesAdded: 1,
      linesDeleted: 0,
      isBinary: false,
      tooLarge: false,
      oldContent: null,
      newContent: null,
    },
  ],
  stats: { filesChanged: 1, insertions: 1, deletions: 0 },
}

type PanelProps = Parameters<typeof WorkspacePanel>[0]

function renderPanel(overrides: Partial<PanelProps> = {}) {
  return render(<WorkspacePanel sessionId="p1" width={700} treeWidth={220} onTreeResize={() => {}} {...overrides} />)
}

beforeEach(() => {
  vi.clearAllMocks()
  useSessionStore.setState({ isChatRunning: false })
  listFiles.mockResolvedValue({ sessionId: 'p1', files: [{ path: 'src/main.ts', size: 5 }] })
  readFile.mockResolvedValue({ path: 'src/main.ts', content: 'hello', size: 5, truncated: false })
  syncFiles.mockResolvedValue({ syncedFiles: 1, failedFiles: 0, deletedFiles: 0, failedDeletes: 0, errors: [] })
  listVersions.mockResolvedValue({ versions: versionRows })
  getDiff.mockResolvedValue(diffIndex)
  vi.mocked(deployAPI.listDeployments).mockResolvedValue({ deployments: [], hash: 'abc123', url: '/deploy/abc123/', activeDeploymentId: null })
})

async function openFile() {
  renderPanel()
  const item = await screen.findByRole('button', { name: /main\.ts/ })
  fireEvent.click(item)
  await waitFor(() => expect(screen.getByLabelText('代码编辑器')).toHaveValue('hello'))
}

describe('工作区面板', () => {
  it('列出文件树，点文件后显示内容', async () => {
    await openFile()
    expect(readFile).toHaveBeenCalledWith('p1', 'src/main.ts')
    expect(screen.getByRole('button', { name: /src/ })).toBeInTheDocument()
  })

  it('改动后点保存，把整份内容写回', async () => {
    await openFile()
    fireEvent.change(screen.getByLabelText('代码编辑器'), { target: { value: 'changed' } })
    fireEvent.click(screen.getByRole('button', { name: /保存/ }))
    await waitFor(() => expect(syncFiles).toHaveBeenCalledWith('p1', { files: { 'src/main.ts': 'changed' } }))
    expect(await screen.findByText('已保存')).toBeInTheDocument()
  })

  it('AI 一轮结束时自动重新列文件', async () => {
    renderPanel()
    await waitFor(() => expect(listFiles).toHaveBeenCalledTimes(1))
    act(() => useSessionStore.setState({ isChatRunning: true }))
    act(() => useSessionStore.setState({ isChatRunning: false }))
    await waitFor(() => expect(listFiles).toHaveBeenCalledTimes(2))
  })

  it('读取失败时给出提示', async () => {
    readFile.mockRejectedValue(new Error('文件不存在'))
    renderPanel()
    fireEvent.click(await screen.findByRole('button', { name: /main\.ts/ }))
    expect(await screen.findByText(/读取文件失败/)).toBeInTheDocument()
  })

  it('切到历史 tab 显示版本列表，点查看改动进入差异详情', async () => {
    renderPanel()
    fireEvent.click(screen.getByRole('button', { name: '版本' }))
    expect(await screen.findByText(/v1 帮我建个页面/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '查看改动 v1' }))
    await waitFor(() => expect(getDiff).toHaveBeenCalledWith('p1', { to: 'v1' }))
    expect(await screen.findByText('1 个文件')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '返回版本列表' }))
    expect(await screen.findByRole('button', { name: '查看改动 v1' })).toBeInTheDocument()
  })

  it('存档卡片点查看改动会自动切到历史 tab 并展开那一版', async () => {
    renderPanel()
    act(() => requestVersionDiff('v1'))
    await waitFor(() => expect(getDiff).toHaveBeenCalledWith('p1', { to: 'v1' }))
    expect(screen.getByRole('button', { name: '返回版本列表' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '版本' })).toHaveClass('bg-secondary')
  })

  it('切到发布 tab 显示发布面板', async () => {
    renderPanel()
    fireEvent.click(screen.getByRole('button', { name: '发布' }))
    expect(await screen.findByText(/还没有发布记录/)).toBeInTheDocument()
    expect(deployAPI.listDeployments).toHaveBeenCalledWith('p1')
    expect(screen.getByRole('button', { name: '发布' })).toHaveClass('bg-secondary')
  })

  it('宽度由外部传入，拖动文件树分隔条会回调', () => {
    const onTreeResize = vi.fn()
    renderPanel({ width: 800, treeWidth: 240, onTreeResize })
    expect(document.querySelector('aside')?.style.width).toBe('800px')
    fireEvent.mouseDown(screen.getByRole('separator'), { clientX: 300 })
    fireEvent.mouseMove(window, { clientX: 330 })
    fireEvent.mouseUp(window)
    expect(onTreeResize).toHaveBeenCalledWith(30)
  })
})
