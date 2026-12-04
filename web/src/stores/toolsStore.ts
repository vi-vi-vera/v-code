import { create } from 'zustand'

type ToolKind = 'mcp' | 'skill'

type ToolsState = {
  selectedMcpInstallationIds: string[]
  selectedSkillIds: string[]
  /** 安装 id → 显示名。选择只在内存里，刷新即丢（与源码一致） */
  nameMap: Record<string, string>
  /** 点一下：已选就取消，未选就选上 */
  toggle: (kind: ToolKind, id: string, name: string) => void
  /** 安装成功后自动选上 */
  select: (kind: ToolKind, id: string, name: string) => void
  /** 移除安装项时把选中也清掉 */
  remove: (id: string) => void
  reset: () => void
}

const empty = { selectedMcpInstallationIds: [], selectedSkillIds: [], nameMap: {} }

export const useToolsStore = create<ToolsState>((set) => ({
  ...empty,

  toggle: (kind, id, name) =>
    set((state) => {
      const nameMap = { ...state.nameMap, [id]: name }
      if (kind === 'mcp') {
        const ids = state.selectedMcpInstallationIds
        return { selectedMcpInstallationIds: ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id], nameMap }
      }
      const ids = state.selectedSkillIds
      return { selectedSkillIds: ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id], nameMap }
    }),

  select: (kind, id, name) =>
    set((state) => {
      const nameMap = { ...state.nameMap, [id]: name }
      if (kind === 'mcp') {
        return state.selectedMcpInstallationIds.includes(id)
          ? { nameMap }
          : { selectedMcpInstallationIds: [...state.selectedMcpInstallationIds, id], nameMap }
      }
      return state.selectedSkillIds.includes(id)
        ? { nameMap }
        : { selectedSkillIds: [...state.selectedSkillIds, id], nameMap }
    }),

  remove: (id) =>
    set((state) => {
      const nameMap = { ...state.nameMap }
      delete nameMap[id]
      return {
        selectedMcpInstallationIds: state.selectedMcpInstallationIds.filter((x) => x !== id),
        selectedSkillIds: state.selectedSkillIds.filter((x) => x !== id),
        nameMap,
      }
    }),

  reset: () => set(empty),
}))
