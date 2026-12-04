import { beforeEach, describe, expect, it } from 'vitest'
import { useToolsStore } from './toolsStore'

beforeEach(() => useToolsStore.getState().reset())

describe('工具选择状态', () => {
  it('点一下选中、再点一下取消，并记录显示名', () => {
    useToolsStore.getState().toggle('mcp', 'm1', 'vcode-demo')
    expect(useToolsStore.getState().selectedMcpInstallationIds).toEqual(['m1'])
    expect(useToolsStore.getState().nameMap.m1).toBe('vcode-demo')
    useToolsStore.getState().toggle('mcp', 'm1', 'vcode-demo')
    expect(useToolsStore.getState().selectedMcpInstallationIds).toEqual([])
  })

  it('MCP 与 Skill 各自独立，安装后自动选中不会重复', () => {
    useToolsStore.getState().select('mcp', 'm1', 'vcode-demo')
    useToolsStore.getState().select('mcp', 'm1', 'vcode-demo')
    useToolsStore.getState().select('skill', 's1', 'vcode-static-page')
    expect(useToolsStore.getState().selectedMcpInstallationIds).toEqual(['m1'])
    expect(useToolsStore.getState().selectedSkillIds).toEqual(['s1'])
  })

  it('移除安装项时把选中与显示名一起清掉', () => {
    useToolsStore.getState().select('mcp', 'm1', 'vcode-demo')
    useToolsStore.getState().select('skill', 's1', 'vcode-static-page')
    useToolsStore.getState().remove('m1')
    expect(useToolsStore.getState().selectedMcpInstallationIds).toEqual([])
    expect(useToolsStore.getState().selectedSkillIds).toEqual(['s1'])
    expect(useToolsStore.getState().nameMap.m1).toBeUndefined()
  })
})
