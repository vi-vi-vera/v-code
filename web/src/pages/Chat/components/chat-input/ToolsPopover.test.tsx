import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { toolsAPI } from '@/services/api/toolsAPI'
import type { InstalledMcp, InstalledSkill } from '@/services/api/types'
import { useToolsStore } from '@/stores/toolsStore'
import { ToolsPopover } from './ToolsPopover'

vi.mock('@/services/api/toolsAPI', () => ({
  toolsAPI: {
    catalog: vi.fn(),
    installed: vi.fn(),
    installMcp: vi.fn(),
    installCustomMcp: vi.fn(),
    uninstallMcp: vi.fn(),
    installSkill: vi.fn(),
    uninstallSkill: vi.fn(),
  },
}))

const catalog = vi.mocked(toolsAPI.catalog)
const installed = vi.mocked(toolsAPI.installed)
const installMcp = vi.mocked(toolsAPI.installMcp)
const installSkill = vi.mocked(toolsAPI.installSkill)
const installCustomMcp = vi.mocked(toolsAPI.installCustomMcp)
const uninstallMcp = vi.mocked(toolsAPI.uninstallMcp)

const mcpRow: InstalledMcp = {
  installationId: 'm1', catalogId: 'demo', name: 'vcode-demo',
  command: 'node', args: ['/tmp/demo.mjs'], env: {}, createdAt: '2026-12-04T00:00:00.000Z',
}
const skillRow: InstalledSkill = {
  installationId: 's1', skillId: 'static-page', name: 'vcode-static-page', createdAt: '2026-12-04T00:00:00.000Z',
}
const customRow: InstalledMcp = {
  installationId: 'm2', catalogId: null, name: 'my-mcp',
  command: 'npx', args: ['-y', 'some-mcp'], env: { FOO: 'bar' }, createdAt: '2026-12-04T00:00:00.000Z',
}

beforeEach(() => {
  vi.clearAllMocks()
  useToolsStore.getState().reset()
  catalog.mockResolvedValue({
    mcps: [{ catalogId: 'demo', name: 'vcode-demo', description: '演示连接器', command: 'node', args: ['/tmp/demo.mjs'] }],
    skills: [{ skillId: 'static-page', name: 'vcode-static-page', description: '静态网页规范' }],
  })
  installed.mockResolvedValue({ mcps: [], skills: [] })
  installMcp.mockResolvedValue({ mcp: mcpRow })
  installSkill.mockResolvedValue({ skill: skillRow })
  installCustomMcp.mockResolvedValue({ mcp: customRow })
  uninstallMcp.mockResolvedValue({ uninstalled: true })
  vi.mocked(toolsAPI.uninstallSkill).mockResolvedValue({ uninstalled: true })
})

function openPopover() {
  render(<ToolsPopover />)
  fireEvent.click(screen.getByRole('button', { name: '选择工具' }))
}

/** 默认停在技能页；要测连接器就点一下页签 */
async function openTab(tab: 'skill' | 'mcp') {
  openPopover()
  if (tab === 'mcp') {
    fireEvent.click(await screen.findByRole('button', { name: '切换到连接器' }))
  } else {
    await screen.findByRole('button', { name: '切换到技能' })
  }
}

describe('工具下拉选择器（技能 / 连接器分两页）', () => {
  it('默认显示技能页，切到连接器页才显示 MCP 与自定义入口', async () => {
    openPopover()
    expect(await screen.findByRole('button', { name: '选择vcode-static-page' })).toBeInTheDocument()
    expect(screen.getByText('静态网页规范')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '选择vcode-demo' })).not.toBeInTheDocument()
    expect(screen.queryByText('添加自定义连接器')).not.toBeInTheDocument()
    expect(screen.getAllByText('未安装')).toHaveLength(1)

    fireEvent.click(screen.getByRole('button', { name: '切换到连接器' }))
    expect(screen.getByRole('button', { name: '选择vcode-demo' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '选择vcode-static-page' })).not.toBeInTheDocument()
    expect(screen.getByText('添加自定义连接器')).toBeInTheDocument()
  })

  it('搜索只在当前页内过滤，空态文案按页签区分', async () => {
    await openTab('skill')
    fireEvent.change(screen.getByLabelText('搜索工具'), { target: { value: 'demo' } })
    expect(screen.queryByRole('button', { name: '选择vcode-static-page' })).not.toBeInTheDocument()
    expect(screen.getByText('没有匹配的技能')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '切换到连接器' }))
    expect(screen.getByRole('button', { name: '选择vcode-demo' })).toBeInTheDocument()
    expect(screen.queryByText('没有匹配的技能')).not.toBeInTheDocument()
  })

  it('技能页点未安装项会安装并自动选中', async () => {
    installed.mockResolvedValueOnce({ mcps: [], skills: [] }).mockResolvedValue({ mcps: [], skills: [skillRow] })
    await openTab('skill')
    fireEvent.click(await screen.findByRole('button', { name: '选择vcode-static-page' }))
    await waitFor(() => expect(installSkill).toHaveBeenCalledWith('static-page'))
    expect(useToolsStore.getState().selectedSkillIds).toEqual(['s1'])
    expect(installMcp).not.toHaveBeenCalled()
  })

  it('连接器页点未安装项会安装并自动选中，按钮显示已选数量', async () => {
    installed.mockResolvedValueOnce({ mcps: [], skills: [] }).mockResolvedValue({ mcps: [mcpRow], skills: [] })
    await openTab('mcp')
    fireEvent.click(await screen.findByRole('button', { name: '选择vcode-demo' }))
    await waitFor(() => expect(installMcp).toHaveBeenCalledWith('demo'))
    expect(useToolsStore.getState().selectedMcpInstallationIds).toEqual(['m1'])
    await waitFor(() => expect(screen.getByRole('button', { name: '选择工具' }).textContent).toContain('1'))
  })

  it('已安装项再点一次取消选中，且不会重复安装', async () => {
    installed.mockResolvedValue({ mcps: [mcpRow], skills: [] })
    useToolsStore.getState().select('mcp', 'm1', 'vcode-demo')
    await openTab('mcp')
    fireEvent.click(await screen.findByRole('button', { name: '选择vcode-demo' }))
    await waitFor(() => expect(useToolsStore.getState().selectedMcpInstallationIds).toEqual([]))
    expect(installMcp).not.toHaveBeenCalled()
  })

  it('移除已安装项时同步清掉选中', async () => {
    installed.mockResolvedValue({ mcps: [mcpRow], skills: [] })
    useToolsStore.getState().select('mcp', 'm1', 'vcode-demo')
    await openTab('mcp')
    fireEvent.click(await screen.findByRole('button', { name: '移除vcode-demo' }))
    await waitFor(() => expect(uninstallMcp).toHaveBeenCalledWith('m1'))
    expect(useToolsStore.getState().selectedMcpInstallationIds).toEqual([])
  })

  it('自定义连接器表单解析参数与环境变量并自动选中', async () => {
    await openTab('mcp')
    fireEvent.click(await screen.findByText('添加自定义连接器'))
    fireEvent.change(screen.getByLabelText('连接器名称'), { target: { value: 'my-mcp' } })
    fireEvent.change(screen.getByLabelText('启动命令'), { target: { value: 'npx' } })
    fireEvent.change(screen.getByLabelText('参数'), { target: { value: '-y some-mcp' } })
    fireEvent.change(screen.getByLabelText('环境变量'), { target: { value: 'FOO=bar\nBAZ=qux' } })
    fireEvent.click(screen.getByRole('button', { name: '添加' }))
    await waitFor(() =>
      expect(installCustomMcp).toHaveBeenCalledWith({
        name: 'my-mcp', command: 'npx', args: ['-y', 'some-mcp'], env: { FOO: 'bar', BAZ: 'qux' },
      }),
    )
    expect(useToolsStore.getState().selectedMcpInstallationIds).toEqual(['m2'])
  })

  it('安装失败时显示后端错误', async () => {
    installMcp.mockRejectedValue(new Error('命令不在白名单'))
    await openTab('mcp')
    fireEvent.click(await screen.findByRole('button', { name: '选择vcode-demo' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('命令不在白名单')
  })
})
