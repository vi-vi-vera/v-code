import { request } from './baseClient'
import type { VersionDiffResult, VersionListResponse } from './types'

/** 版本历史：列表与差异。恢复仍走 sessionAPI.restoreVersion（第 8 步已有接口） */
export const versionAPI = {
  listVersions: (sessionId: string) => request<VersionListResponse>(`/api/sessions/${sessionId}/versions`),

  getDiff: (sessionId: string, params: { to: string; from?: string; filePath?: string }) =>
    request<VersionDiffResult>(`/api/sessions/${sessionId}/versions/diff`, { query: params }),
}
