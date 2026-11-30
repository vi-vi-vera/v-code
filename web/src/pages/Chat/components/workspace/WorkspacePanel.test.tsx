import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fileAPI } from '@/services/api/fileAPI'
import { useSessionStore } from '@/stores/sessionStore'
import { WorkspacePanel } from './WorkspacePanel'

// jsdom 里不加载真正的 Monaco，用一个普通的 textarea 代替
vi.mock('@monaco-editor/react', () => ({
  default: ({ value, onChange }: { value: string; onChange: (next?: string) => void }) => (
    <textarea aria-label="代码编辑器" value={value} onChange={(e) => onChange(e.target.value)} />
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

const listFiles = vi.mocked(fileAPI.listFiles)
const readFile = vi.mocked(fileAPI.readFile)
const syncFiles = vi.mocked(fileAPI.syncFiles)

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
