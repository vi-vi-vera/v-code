import { request } from './baseClient'
import type { CustomMcpInput, InstalledMcp, InstalledSkill, McpCatalogItem, SkillCatalogItem } from './types'

/** 用户级 MCP / Skill：目录、已安装、安装、自定义 stdio 连接器、移除 */
export const toolsAPI = {
  async catalog() {
    const [mcps, skills] = await Promise.all([
      request<{ mcps: McpCatalogItem[] }>('/api/agent/mcps/catalog'),
      request<{ skills: SkillCatalogItem[] }>('/api/agent/skills/catalog'),
    ])
    return { mcps: mcps.mcps, skills: skills.skills }
  },

  async installed() {
    const [mcps, skills] = await Promise.all([
      request<{ mcps: InstalledMcp[] }>('/api/agent/mcps/installed'),
      request<{ skills: InstalledSkill[] }>('/api/agent/skills/installed'),
    ])
    return { mcps: mcps.mcps, skills: skills.skills }
  },

  installMcp: (catalogId: string) =>
    request<{ mcp: InstalledMcp }>('/api/agent/mcps/install', { method: 'POST', body: { catalogId } }),

  installCustomMcp: (body: CustomMcpInput) =>
    request<{ mcp: InstalledMcp }>('/api/agent/mcps/install-custom', { method: 'POST', body }),

  uninstallMcp: (installationId: string) =>
    request<{ uninstalled: boolean }>(`/api/agent/mcps/install/${installationId}`, { method: 'DELETE' }),

  installSkill: (skillId: string) =>
    request<{ skill: InstalledSkill }>('/api/agent/skills/install', { method: 'POST', body: { skillId } }),

  uninstallSkill: (installationId: string) =>
    request<{ uninstalled: boolean }>(`/api/agent/skills/install/${installationId}`, { method: 'DELETE' }),
}
