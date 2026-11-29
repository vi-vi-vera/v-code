import { eq, sql } from 'drizzle-orm'
import request from 'supertest'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { createAuthService } from '../src/auth/service.js'
import { createDb } from '../src/db/client.js'
import { authSessions, projects, users } from '../src/db/schema.js'
import { TEST_DATABASE_URL } from './global-setup.js'
import { chatDeps, FakeSandbox } from './helpers.js'

const { db, pool } = createDb(TEST_DATABASE_URL)
afterAll(() => pool.end())

beforeEach(async () => {
  await db.execute(
    sql`truncate auth_sessions, versions, users, projects, threads, conversations, messages, claude_session_entries cascade`,
  )
})

/** 假的 GitHub：只替换两个 HTTP 调用，不真发请求 */
function mockGithub(overrides: { tokenError?: boolean; user?: object } = {}) {
  const calls: string[] = []
  const fetchImpl = (async (input: string | URL | Request) => {
    const url = String(input)
    calls.push(url)
    const json = (body: object) =>
      new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
    if (url.includes('/login/oauth/access_token')) {
      return overrides.tokenError
        ? json({ error: 'bad_verification_code' })
        : json({ access_token: 'test_access_token', token_type: 'bearer' })
    }
    if (url.includes('api.github.com/user')) {
      return json(overrides.user ?? { id: 123456, login: 'vi-vi-vera', avatar_url: 'https://avatars.example/u.png' })
    }
    throw new Error(`unexpected fetch: ${url}`)
  }) as typeof fetch
  return { fetchImpl, calls }
}

function makeApp(fetchImpl: typeof fetch) {
  const auth = createAuthService({
    db,
    clientId: 'test-client-id',
    clientSecret: 'test-client-secret',
    appBaseUrl: 'http://localhost:4000',
    fetchImpl,
  })
  return createApp(chatDeps(db, new FakeSandbox(), auth))
}

async function login(app: ReturnType<typeof createApp>) {
  const start = await request(app).get('/api/auth/github')
  const state = new URL(start.headers.location!).searchParams.get('state')!
  const stateCookie = (start.headers['set-cookie'] as unknown as string[])
    .find((c) => c.startsWith('vcode_oauth_state='))!
    .split(';')[0]!
  const cb = await request(app)
    .get('/api/auth/github/callback')
    .query({ code: 'test-code', state })
    .set('Cookie', stateCookie)
  expect(cb.status).toBe(302)
  expect(cb.headers.location).toBe('/')
  const sessionCookie = (cb.headers['set-cookie'] as unknown as string[])
    .find((c) => c.startsWith('vcode_session='))!
    .split(';')[0]!
  return { state, stateCookie, sessionCookie }
}

describe('GitHub 登录', () => {
  it('未登录时 /api 返回 401，健康检查仍在白名单里', async () => {
    const app = makeApp(mockGithub().fetchImpl)

    const blocked = await request(app).get('/api/projects')
    expect(blocked.status).toBe(401)
    expect(blocked.body).toMatchObject({ code: 1, status: 'error', message: '未登录' })
    expect((await request(app).get('/api/health')).status).toBe(200)
    expect((await request(app).get('/api/auth/me')).status).toBe(401)
  })

  it('授权跳转带上 client_id、回调地址、state，并把 state 放进 httpOnly cookie', async () => {
    const app = makeApp(mockGithub().fetchImpl)

    const res = await request(app).get('/api/auth/github')

    expect(res.status).toBe(302)
    const url = new URL(res.headers.location!)
    expect(`${url.origin}${url.pathname}`).toBe('https://github.com/login/oauth/authorize')
    expect(url.searchParams.get('client_id')).toBe('test-client-id')
    expect(url.searchParams.get('redirect_uri')).toBe('http://localhost:4000/api/auth/github/callback')
    expect(url.searchParams.get('state')).toMatch(/^[0-9a-f]{48}$/)
    const cookies = (res.headers['set-cookie'] as unknown as string[]).join(';')
    expect(cookies).toContain('vcode_oauth_state=')
    expect(cookies).toContain('HttpOnly')
    expect(cookies).toContain('SameSite=Lax')
  })

  it('回调成功后建用户、建会话，之后可以带 cookie 访问受保护接口', async () => {
    const { fetchImpl, calls } = mockGithub()
    const app = makeApp(fetchImpl)

    const { sessionCookie } = await login(app)

    expect(calls).toHaveLength(2)
    const [user] = await db.select().from(users).where(eq(users.githubId, '123456'))
    expect(user).toMatchObject({ name: 'vi-vi-vera', avatarUrl: 'https://avatars.example/u.png' })
    const sessions = await db.select().from(authSessions)
    expect(sessions).toHaveLength(1)
    expect(sessions[0]!.userId).toBe(user!.id)

    const me = await request(app).get('/api/auth/me').set('Cookie', sessionCookie)
    expect(me.body.data.user).toMatchObject({ id: user!.id, name: 'vi-vi-vera' })
    expect((await request(app).get('/api/projects').set('Cookie', sessionCookie)).status).toBe(200)
  })

  it('state 对不上就拒绝，且不去换 token', async () => {
    const { fetchImpl, calls } = mockGithub()
    const app = makeApp(fetchImpl)

    const res = await request(app)
      .get('/api/auth/github/callback')
      .query({ code: 'test-code', state: 'forged' })
      .set('Cookie', 'vcode_oauth_state=expected')

    expect(res.status).toBe(302)
    expect(res.headers.location).toBe('/?auth_error=login_failed')
    expect(calls).toHaveLength(0)
    expect(await db.select().from(authSessions)).toHaveLength(0)
  })

  it('GitHub 换 token 失败时回到登录页，不建用户也不发会话', async () => {
    const { fetchImpl } = mockGithub({ tokenError: true })
    const app = makeApp(fetchImpl)

    const start = await request(app).get('/api/auth/github')
    const state = new URL(start.headers.location!).searchParams.get('state')!
    const stateCookie = (start.headers['set-cookie'] as unknown as string[])[0]!.split(';')[0]!
    const res = await request(app)
      .get('/api/auth/github/callback')
      .query({ code: 'bad', state })
      .set('Cookie', stateCookie)

    expect(res.status).toBe(302)
    expect(res.headers.location).toBe('/?auth_error=login_failed')
    expect(await db.select().from(users)).toHaveLength(0)
    expect(await db.select().from(authSessions)).toHaveLength(0)
  })

  it('退出登录会吊销会话，过期会话同样被拒绝', async () => {
    const app = makeApp(mockGithub().fetchImpl)
    const { sessionCookie } = await login(app)

    const logout = await request(app).post('/api/auth/logout').set('Cookie', sessionCookie)
    expect(logout.status).toBe(200)
    expect(logout.body.data).toMatchObject({ loggedOut: true })
    expect(await db.select().from(authSessions)).toHaveLength(0)
    expect((await request(app).get('/api/projects').set('Cookie', sessionCookie)).status).toBe(401)

    const { sessionCookie: second } = await login(app)
    await db.update(authSessions).set({ expiresAt: new Date(Date.now() - 1000) })
    expect((await request(app).get('/api/projects').set('Cookie', second)).status).toBe(401)
  })

  it('第一个真实用户接管 local 用户留下的项目', async () => {
    const app = makeApp(mockGithub().fetchImpl)
    const [local] = await db.insert(users).values({ name: 'local' }).returning()
    const [project] = await db.insert(projects).values({ ownerId: local!.id, name: '旧项目' }).returning()

    await login(app)

    const [row] = await db.select().from(projects).where(eq(projects.id, project!.id))
    const [user] = await db.select().from(users).where(eq(users.githubId, '123456'))
    expect(row!.ownerId).toBe(user!.id)
  })
})
