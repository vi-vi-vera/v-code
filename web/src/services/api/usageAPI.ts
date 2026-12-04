import { request } from './baseClient'
import type { UsageSummary } from './types'

/** 用量统计：不传 days 表示全部历史 */
export const usageAPI = {
  summary: (days?: number) =>
    request<UsageSummary>('/api/usage/summary', { query: days === undefined ? {} : { days } }),
}
