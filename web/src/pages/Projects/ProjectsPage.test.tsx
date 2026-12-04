import { render, screen, waitFor } from '@testing-library/react'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { projectAPI } from '@/services/api/projectAPI'
import type { ProjectListResponse, ProjectSummary } from '@/services/api/types'
import { usageAPI } from '@/services/api/usageAPI'
import { writePendingImport } from '@/utils/pendingImport'
import { ProjectsPage } from './index'

vi.mock('@/services/api/projectAPI', () => ({ projectAPI: { listProjects: vi.fn(), updateProject: vi.fn() } }))
vi.mock('@/services/api/usageAPI', () => ({ usageAPI: { summary: vi.fn() } }))
vi.mock('@/services/api/sessionAPI', () => ({ sessionAPI: { deleteSession: vi.fn() } }))
vi.mock('@/components/UserMenu', () => ({ UserMenu: () => null }))

const listProjects = vi.mocked(projectAPI.listProjects)

function project(overrides: Partial<ProjectSummary> = {}): ProjectSummary {
  return {
    projectId: 'p1', sessionId: 'p1', name: 'demo', isPinned: false,
    pinnedAt: null, createdAt: '2026-12-04T00:00:00.000Z', updatedAt: '2026-12-04T00:00:00.000Z',
    ...overrides,
  }
}

function list(projects: ProjectSummary[]): ProjectListResponse {
  return { projects, count: projects.length, total: projects.length, limit: 20, offset: 0 }
}

function renderPage() {
  const router = createMemoryRouter(
    [
      { path: '/projects', element: <ProjectsPage /> },
      { path: '/code/:id', element: <div>项目页</div> },
    ],
    { initialEntries: ['/projects'] },
  )
  render(<RouterProvider router={router} />)
  return router
}

beforeEach(() => {
  vi.clearAllMocks()
  sessionStorage.clear()
  vi.stubGlobal('IntersectionObserver', class {
    observe() {}
    unobserve() {}
    disconnect() {}
  })
  vi.mocked(usageAPI.summary).mockResolvedValue({
    totals: { turns: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, durationMs: 0 },
    byProject: [],
    recent: [],
  })
})

describe('项目列表里的 Git 导入状态', () => {
  it('导入中显示徽标，且不能点进项目', async () => {
    listProjects.mockResolvedValue(list([project({ importStatus: 'running' })]))
    renderPage()
    expect(await screen.findByText('导入中…')).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'demo' })).not.toBeInTheDocument()
    expect(screen.getByLabelText('demo 导入中')).toBeInTheDocument()
  })

  it('导入失败显示原因，项目仍可打开', async () => {
    listProjects.mockResolvedValue(list([project({ importStatus: 'failed', importError: '仓库不存在' })]))
    renderPage()
    expect(await screen.findByText(/导入失败：仓库不存在/)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'demo' })).toBeInTheDocument()
  })

  it('每 2 秒轮询，导入完成后徽标消失、链接恢复', async () => {
    listProjects
      .mockResolvedValueOnce(list([project({ importStatus: 'running' })]))
      .mockResolvedValue(list([project({ importStatus: 'success' })]))
    renderPage()
    expect(await screen.findByText('导入中…')).toBeInTheDocument()
    await waitFor(() => expect(screen.getByRole('link', { name: 'demo' })).toBeInTheDocument(), { timeout: 4000 })
    expect(screen.queryByText('导入中…')).not.toBeInTheDocument()
    expect(listProjects.mock.calls.length).toBeGreaterThanOrEqual(2)
  }, 6000)

  it('入口在首页，列表页只显示状态、不重复放入口', async () => {
    listProjects.mockResolvedValue(list([project({ importStatus: 'running' })]))
    renderPage()
    expect(await screen.findByText('导入中…')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '从 Git 导入' })).not.toBeInTheDocument()
  })

  it('本次导入成功后自动打开项目页', async () => {
    writePendingImport('p1')
    listProjects.mockResolvedValue(list([project({ importStatus: 'success' })]))
    const router = renderPage()
    await waitFor(() => expect(router.state.location.pathname).toBe('/code/p1'))
    expect(sessionStorage.getItem('vcode:pending-import-project')).toBeNull()
  })

  it('导入失败留在列表页看原因，不会自动跳走', async () => {
    writePendingImport('p1')
    listProjects.mockResolvedValue(list([project({ importStatus: 'failed', importError: '仓库不存在' })]))
    const router = renderPage()
    expect(await screen.findByText(/导入失败：仓库不存在/)).toBeInTheDocument()
    expect(router.state.location.pathname).toBe('/projects')
    await waitFor(() => expect(sessionStorage.getItem('vcode:pending-import-project')).toBeNull())
  })
})
