import { request } from './baseClient'
import type { DeploymentInfo, DeploymentList, StartDeployment } from './types'

/** 静态网站发布：站点地址由后端下发，前端不自己拼 */
export const deployAPI = {
  publish: (sessionId: string) =>
    request<StartDeployment>(`/api/deploy/${sessionId}`, { method: 'POST' }),

  listDeployments: (sessionId: string) =>
    request<DeploymentList>(`/api/deploy/${sessionId}`),

  getStatus: (sessionId: string, deploymentId: string) =>
    request<DeploymentInfo>(`/api/deploy/${sessionId}/status/${deploymentId}`),

  offline: (sessionId: string, deploymentId: string) =>
    request<{ offlined: boolean }>(`/api/deploy/${sessionId}/${deploymentId}/offline`, { method: 'POST' }),
}
