import { request } from './baseClient'
import type { PreviewState } from './types'

/** 实时预览状态与启动清单（URL 一律由后端下发，前端不拼容器地址） */
export const previewAPI = {
  getPreview: (sessionId: string) => request<PreviewState>(`/api/preview/${sessionId}`),

  startPreview: (sessionId: string, force = false) =>
    request<PreviewState>(`/api/preview/${sessionId}/start`, {
      method: 'POST',
      query: force ? { force: 1 } : undefined,
    }),

  stopPreview: (sessionId: string) =>
    request<PreviewState>(`/api/preview/${sessionId}/stop`, { method: 'POST' }),
}
