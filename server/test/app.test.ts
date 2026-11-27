import request from 'supertest'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { createApp as createAppWithDeps } from '../src/app.js'
import { loadEnv } from '../src/config/env.js'
import { createDb, type Db } from '../src/db/client.js'
import { TEST_DATABASE_URL } from './global-setup.js'
import { chatDeps, FakeSandbox } from './helpers.js'

const createApp = ({ db }: { db: Db }) => createAppWithDeps(chatDeps(db, new FakeSandbox()))

const DB_URL = 'postgres://vcode:vcode@localhost:5433/vcode'
const REQUIRED = {
  DATABASE_URL: DB_URL,
  ANTHROPIC_BASE_URL: 'https://gateway.example',
  ANTHROPIC_AUTH_TOKEN: 'token',
  ANTHROPIC_MODEL: 'model',
  SESSION_STORE_TOKEN_SECRET: 'x'.repeat(32),
}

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
    expect(res.body).toMatchObject({ code: 1, status: 'error' })
  })
})

describe('loadEnv', () => {
  it('applies defaults', () => {
    expect(loadEnv(REQUIRED)).toEqual({
      ...REQUIRED,
      NODE_ENV: 'development',
      PORT: 4000,
      SANDBOX_IMAGE: 'v-code-sandbox:dev',
      SANDBOX_CALLBACK_BASE_URL: 'http://host.docker.internal:4000',
    })
  })

  it('requires a long enough session store token secret', () => {
    expect(() => loadEnv({ ...REQUIRED, SESSION_STORE_TOKEN_SECRET: 'short' })).toThrow(/SESSION_STORE_TOKEN_SECRET/)
  })

  it('rejects invalid PORT', () => {
    expect(() => loadEnv({ ...REQUIRED, PORT: 'abc' })).toThrow(/Invalid environment variables/)
  })

  it('requires a postgres DATABASE_URL', () => {
    expect(() => loadEnv({ ...REQUIRED, DATABASE_URL: undefined })).toThrow(/DATABASE_URL/)
    expect(() => loadEnv({ ...REQUIRED, DATABASE_URL: 'mysql://localhost/x' })).toThrow(/DATABASE_URL/)
  })

  it('requires model gateway settings', () => {
    expect(() => loadEnv({ ...REQUIRED, ANTHROPIC_AUTH_TOKEN: '' })).toThrow(/ANTHROPIC_AUTH_TOKEN/)
    expect(() => loadEnv({ ...REQUIRED, ANTHROPIC_BASE_URL: 'not a url' })).toThrow(/ANTHROPIC_BASE_URL/)
  })
})
