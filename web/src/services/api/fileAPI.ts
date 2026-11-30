import { request } from './baseClient'
import type { SyncFilesResult, WorkspaceFile, WorkspaceFileContent } from './types'

/** 工作区文件接口（路径与源码 workspaceAPI 一致） */
export const fileAPI = {
  listFiles: (sessionId: string) =>
    request<{ sessionId: string; files: WorkspaceFile[] }>('/api/workspaces/files/list', {
      method: 'POST',
      body: { sessionId },
    }),

  readFile: (sessionId: string, path: string) =>
    request<WorkspaceFileContent>('/api/workspaces/files/read', { method: 'POST', body: { sessionId, path } }),

  syncFiles: (sessionId: string, payload: { files?: Record<string, string>; deletedPaths?: string[] }) =>
    request<SyncFilesResult>('/api/workspaces/files/sync', { method: 'POST', body: { sessionId, ...payload } }),
}
