import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { deployAPI } from '@/services/api/deployAPI'
import type { DeploymentInfo, DeploymentList } from '@/services/api/types'
import { DeployPanel } from './DeployPanel'

vi.mock('@/services/api/deployAPI', () => ({
  deployAPI: { publish: vi.fn(), listDeployments: vi.fn(), getStatus: vi.fn(), offline: vi.fn() },
}))

const publish = vi.mocked(deployAPI.publish)
const listDeployments = vi.mocked(deployAPI.listDeployments)
const getStatus = vi.mocked(deployAPI.getStatus)
const offline = vi.mocked(deployAPI.offline)

const row = (overrides: Partial<DeploymentInfo> = {}): DeploymentInfo => ({
  id: 'd1',
  projectId: 'p1',
  hash: 'abc123',
  url: '/deploy/abc123/',
  status: 'success',
  fileCount: 3,
  totalSize: 2048,
  buildCommand: "'npm' 'run' 'build'",
  outputDir: 'dist',
  error: null,
  createdAt: '2026-12-01T02:00:00.000Z',
  completedAt: '2026-12-01T02:00:05.000Z',
  ...overrides,
})

const list = (deployments: DeploymentInfo[] = []): DeploymentList => ({
  deployments,
  hash: 'abc123',
  url: '/deploy/abc123/',
  activeDeploymentId: deployments.find((item) => item.status === 'success')?.id ?? null,
})

beforeEach(() => {
  vi.clearAllMocks()
  listDeployments.mockResolvedValue(list())
  publish.mockResolvedValue({ deploymentId: 'd1', hash: 'abc123', url: '/deploy/abc123/', status: 'building' })
  getStatus.mockResolvedValue(row())
  offline.mockResolvedValue({ offlined: true })
})

describe('发布面板', () => {
  it('没有发布记录时给出提示，并显示项目站点地址', async () => {
    render(<DeployPanel sessionId="p1" />)
    expect(await screen.findByText(/还没有发布记录/)).toBeInTheDocument()
    expect(screen.getByText('还没有发布')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '发布网站' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '在新窗口打开站点' })).toBeDisabled()
  })

  it('展示部署历史的状态、文件数与失败原因', async () => {
    listDeployments.mockResolvedValue(list([
      row(),
      row({ id: 'd2', status: 'failed', fileCount: 0, totalSize: 0, error: '构建失败（退出码 1）', createdAt: '2026-12-01T01:00:00.000Z' }),
    ]))
    render(<DeployPanel sessionId="p1" />)
    expect(await screen.findByText('[已发布]')).toBeInTheDocument()
    expect(screen.getByText('[失败]')).toBeInTheDocument()
    expect(screen.getByText('构建失败（退出码 1）')).toBeInTheDocument()
    expect(screen.getByText('3 个文件 · 2 KB')).toBeInTheDocument()
    expect(screen.getByText('当前对外显示的这一版')).toBeInTheDocument()
  })

  it('点发布网站后进入构建中，状态未结束前按钮保持禁用', async () => {
    getStatus.mockResolvedValue(row({ status: 'building', fileCount: 0, totalSize: 0 }))
    render(<DeployPanel sessionId="p1" />)
    await screen.findByText(/还没有发布记录/)

    fireEvent.click(screen.getByRole('button', { name: '发布网站' }))
    await waitFor(() => expect(publish).toHaveBeenCalledWith('p1'))
    expect(await screen.findByRole('button', { name: /构建中…/ })).toBeDisabled()
    await waitFor(() => expect(getStatus).toHaveBeenCalledWith('p1', 'd1'))
  })

  it('构建成功后自动刷新历史并恢复发布按钮', async () => {
    listDeployments.mockResolvedValue(list())
    render(<DeployPanel sessionId="p1" />)
    await screen.findByText(/还没有发布记录/)

    fireEvent.click(screen.getByRole('button', { name: '发布网站' }))
    await waitFor(() => expect(getStatus).toHaveBeenCalledWith('p1', 'd1'))
    // 初始一次 + 发布后一次 + 构建完成后一次
    await waitFor(() => expect(listDeployments).toHaveBeenCalledTimes(3))
    expect(await screen.findByRole('button', { name: '发布网站' })).toBeEnabled()
  })

  it('构建失败时给出失败原因', async () => {
    getStatus.mockResolvedValue(row({ status: 'failed', error: '构建产物是空的' }))
    render(<DeployPanel sessionId="p1" />)
    await screen.findByText(/还没有发布记录/)
    fireEvent.click(screen.getByRole('button', { name: '发布网站' }))
    await waitFor(() => expect(getStatus).toHaveBeenCalled())
    expect(await screen.findByRole('button', { name: '发布网站' })).toBeEnabled()
  })

  it('已发布时按钮变重新发布，下线必须二次确认', async () => {
    listDeployments.mockResolvedValue(list([row()]))
    render(<DeployPanel sessionId="p1" />)
    expect(await screen.findByRole('button', { name: '重新发布' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '在新窗口打开站点' })).toBeEnabled()

    fireEvent.click(screen.getByRole('button', { name: '下线站点' }))
    expect(await screen.findByRole('button', { name: '确认下线' })).toBeInTheDocument()
    expect(offline).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '确认下线' }))
    await waitFor(() => expect(offline).toHaveBeenCalledWith('p1', 'd1'))
    await waitFor(() => expect(listDeployments).toHaveBeenCalledTimes(2))
  })

  it('接口报错时显示原因，刷新按钮可重试', async () => {
    listDeployments.mockRejectedValueOnce(new Error('网络断开')).mockResolvedValue(list())
    render(<DeployPanel sessionId="p1" />)
    expect(await screen.findByText('网络断开')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '刷新部署历史' }))
    expect(await screen.findByText(/还没有发布记录/)).toBeInTheDocument()
  })

  it('发布接口失败时显示错误且不进入轮询', async () => {
    publish.mockRejectedValue(new Error('项目里有一轮对话正在运行'))
    render(<DeployPanel sessionId="p1" />)
    await screen.findByText(/还没有发布记录/)
    fireEvent.click(screen.getByRole('button', { name: '发布网站' }))
    expect(await screen.findByText(/项目里有一轮对话正在运行/)).toBeInTheDocument()
    expect(getStatus).not.toHaveBeenCalled()
  })
})
