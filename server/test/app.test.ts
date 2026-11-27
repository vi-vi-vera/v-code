import request from 'supertest'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { createApp } from '../src/app.js'
import { loadEnv } from '../src/config/env.js'
import { createDb } from '../src/db/client.js'
import { TEST_DATABASE_URL } from './global-setup.js'

const DB_URL = 'postgres://vcode:vcode@localhost:5433/vcode'

describe('app', () => {
  const { db, pool } = createDb(TEST_DATABASE_URL)
  afterAll(() => pool.end())

  it('GET /api/health returns ok when database is reachable', async () => {
    const res = await request(createApp({ db })).get('/api/health')
    expect(res.status).toBe(200)
    expect(res.body).toEqual({ status: 'ok', db: 'ok' })
  })

  it('GET /api/health returns 503 when database is unreachable', async () => {
    const broken = createDb('postgres://vcode:vcode@localhost:1/vcode')
    const res = await request(createApp({ db: broken.db })).get('/api/health')
    await broken.pool.end()
    expect(res.status).toBe(503)
    expect(res.body).toEqual({ status: 'error', db: 'error' })
  })

  it('survives an idle connection being terminated by the database', async () => {
    const victim = createDb(TEST_DATABASE_URL)
    const idle = await victim.pool.connect()
    const { rows } = await idle.query<{ pid: number }>('select pg_backend_pid() as pid')
    idle.release()

    await pool.query('select pg_terminate_backend($1)', [rows[0]!.pid])
    await vi.waitFor(() => expect(victim.pool.totalCount).toBe(0))

    const res = await request(createApp({ db: victim.db })).get('/api/health')
    await victim.pool.end()
    expect(res.status).toBe(200)
  })

  it('unknown route returns 404 json', async () => {
    const res = await request(createApp({ db })).get('/api/nope')
    expect(res.status).toBe(404)
    expect(res.body.error.code).toBe('not_found')
  })
})

describe('loadEnv', () => {
  it('applies defaults', () => {
    expect(loadEnv({ DATABASE_URL: DB_URL })).toEqual({
      NODE_ENV: 'development',
      PORT: 4000,
      DATABASE_URL: DB_URL,
    })
  })

  it('rejects invalid PORT', () => {
    expect(() => loadEnv({ DATABASE_URL: DB_URL, PORT: 'abc' })).toThrow(/Invalid environment variables/)
  })

  it('requires a postgres DATABASE_URL', () => {
    expect(() => loadEnv({})).toThrow(/DATABASE_URL/)
    expect(() => loadEnv({ DATABASE_URL: 'mysql://localhost/x' })).toThrow(/DATABASE_URL/)
  })
})
