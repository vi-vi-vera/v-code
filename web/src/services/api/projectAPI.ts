import { request } from './baseClient'
import type { ProjectListResponse, ProjectSummary } from './types'

/** 项目接口（路径与源码 projectAPI 一致） */
export const projectAPI = {
  listProjects: (params: { limit?: number; offset?: number } = {}) =>
    request<ProjectListResponse>('/api/projects', { query: params }),

  /** 新建项目；prompt 由后端保存，进入聊天页后自动发出 */
  createProject: (body: { name?: string; prompt?: string }) =>
    request<{ project: ProjectSummary }>('/api/projects', { method: 'POST', body }),

  /** 改名 / 置顶 */
  updateProject: (projectId: string, body: { name?: string; pinned?: boolean }) =>
    request<ProjectSummary>(`/api/projects/${projectId}`, { method: 'PATCH', body }),
}
