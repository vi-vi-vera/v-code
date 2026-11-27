import { sql } from 'drizzle-orm'
import request from 'supertest'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { createDb } from '../src/db/client.js'
import { projects, threads, users } from '../src/db/schema.js'
import { createSessionStoreTokens, SESSION_STORE_TOKEN_HEADER } from '../src/session-store/token.js'
import { TEST_DATABASE_URL } from './global-setup.js'
import { chatDeps, FakeSandbox, TEST_TOKEN_SECRET } from './helpers.js'

const { db, pool } = createDb(TEST_DATABASE_URL)
afterAll(() => pool.end())

const BASE = '/api/agent/sandbox/claude-session-store'
const tokens = createSessionStoreTokens(TEST_TOKEN_SECRET)
let app: ReturnType<typeof createApp>
let scope: { projectId: string; threadId: string; userId: string }
let otherThreadId: string

beforeEach(async () => {
  await db.execute(sql`truncate users, projects, threads, conversations, messages, claude_session_entries cascade`)
  app = createApp(chatDeps(db, new FakeSandbox()))
  const [user] = await db.insert(users).values({ name: "u" }).returning()
  const [project] = await db.insert(projects).values({ ownerId: user!.id, name: 'p' }).returning()
  const [thread, other] = await db.insert(threads).values([{ projectId: project!.id }, { projectId: project!.id }]).returning()
  scope = { projectId: project!.id, threadId: thread!.id, userId: user!.id }
  otherThreadId = other!.id
})

function call(action: string, body: object, token = tokens.create(scope)) {
  return request(app).post(`${BASE}/${action}`).set(SESSION_STORE_TOKEN_HEADER, token).send(body)
}

const key = { projectKey: '-workspace', sessionId: 's1' }

describe('session store token', () => {
  it('round-trips the claims', () => {
    expect(tokens.verify(tokens.create(scope))).toMatchObject({ version: 'v1', ...scope })
  })

  it('rejects tampered, foreign, malformed and expired tokens', () => {
    const token = tokens.create(scope)
    const [v, payload, sig] = token.split('.')
    const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(payload!, 'base64url').toString()), threadId: otherThreadId })).toString('base64url')
    expect(() => tokens.verify(`${v}.${forged}.${sig}`)).toThrow(/signature/)
    expect(() => createSessionStoreTokens('another-secret-another-secret-0000').verify(token)).toThrow(/signature/)
    expect(() => tokens.verify('garbage')).toThrow(/malformed/)
    expect(() => tokens.verify(undefined)).toThrow(/missing/)
    expect(() => createSessionStoreTokens(TEST_TOKEN_SECRET, -1).verify(createSessionStoreTokens(TEST_TOKEN_SECRET, -1).create(scope))).toThrow(/expired/)
  })
})

describe('claude-session-store routes', () => {
  it('appends and loads entries in order, ignoring duplicate uuids', async () => {
    expect((await call('load', { key })).body).toEqual({ entries: null })
    await call('append', { key, entries: [{ type: 'user', uuid: 'u1' }, { type: 'assistant', uuid: 'u2' }] })
    // SDK 重试时会重复发送同一批
    await call('append', { key, entries: [{ type: 'assistant', uuid: 'u2' }, { type: 'summary' }] })
    const res = await call('load', { key })
    expect(res.status).toBe(200)
    expect(res.body.entries).toEqual([{ type: 'user', uuid: 'u1' }, { type: 'assistant', uuid: 'u2' }, { type: 'summary' }])
  })

  it('keeps subpaths separate and lists them', async () => {
    await call('append', { key, entries: [{ type: 'user', uuid: 'm' }] })
    await call('append', { key: { ...key, subpath: 'subagents/a' }, entries: [{ type: 'user', uuid: 'm' }] })
    expect((await call('load', { key })).body.entries).toHaveLength(1)
    expect((await call('list-subkeys', { key })).body).toEqual({ subkeys: ['subagents/a'] })
    const sessions = (await call('list-sessions', { projectKey: '-workspace' })).body.sessions
    expect(sessions).toEqual([{ sessionId: 's1', mtime: expect.any(Number) }])
  })

  it('deletes a whole session', async () => {
    await call('append', { key, entries: [{ type: 'user', uuid: 'x' }] })
    await call('delete', { key })
    expect((await call('load', { key })).body.entries).toBeNull()
  })

  it('scopes every request to the thread in the token', async () => {
    await call('append', { key, entries: [{ type: 'user', uuid: 'x' }] })
    const other = tokens.create({ ...scope, threadId: otherThreadId })
    expect((await call('load', { key }, other)).body.entries).toBeNull()
  })

  it('rejects requests without a valid token and bad payloads', async () => {
    const res = await request(app).post(`${BASE}/load`).send({ key })
    expect(res.status).toBe(401)
    expect(res.body).toMatchObject({ code: 1, status: 'error' })
    expect((await call('load', { key }, 'v1.x.y')).status).toBe(401)
    expect((await call('append', { key: { projectKey: '' }, entries: [] })).status).toBe(400)
  })
})
