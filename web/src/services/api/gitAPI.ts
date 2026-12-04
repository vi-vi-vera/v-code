import { request } from './baseClient'
import type { ImportRepoResult } from './types'

/** Git 导入：接口立即返回 202，clone 在后台跑，列表接口带状态给前端轮询 */
export const gitAPI = {
  importRepo: (body: { url: string; branch?: string; name?: string }) =>
    request<ImportRepoResult>('/api/projects/import-git', { method: 'POST', body }),
}
