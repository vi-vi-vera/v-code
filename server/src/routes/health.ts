import { sql } from 'drizzle-orm'
import { Router } from 'express'
import type { Db } from '../db/client.js'

export function createHealthRouter(db: Db) {
  const router = Router()

  router.get('/', async (_req, res) => {
    try {
      await db.execute(sql`select 1`)
      res.json({ status: 'ok', db: 'ok' })
    } catch {
      res.status(503).json({ status: 'error', db: 'error' })
    }
  })

  return router
}
