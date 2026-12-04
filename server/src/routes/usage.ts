import { Router } from 'express'
import { z } from 'zod'
import type { Db } from '../db/client.js'
import { parseBody, sendSuccess } from '../http.js'
import { fetchUsageRows, summarizeUsage } from '../usage/service.js'

/** GET /api/usage/summary?days= 只统计当前用户的项目；days 省略为全部历史 */
export function createUsageRouter(db: Db) {
  const router = Router()
  const querySchema = z.object({ days: z.coerce.number().int().min(1).max(365).optional() })

  router.get('/summary', async (req, res) => {
    const { days } = parseBody(querySchema, req.query)
    const rows = await fetchUsageRows(db, req.userId, days)
    sendSuccess(res, summarizeUsage(rows))
  })

  return router
}
