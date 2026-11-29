import { createHash, randomBytes } from 'node:crypto'
import { and, eq, gt, isNotNull, ne } from 'drizzle-orm'
import { Router } from 'express'
import type { Request, RequestHandler, Response } from 'express'
import type { Db } from '../db/client.js'
import { authSessions, projects, users } from '../db/schema.js'
import { sendSuccess } from '../http.js'

const SESSION_COOKIE = 'vcode_session'
const STATE_COOKIE = 'vcode_oauth_state'
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000
const STATE_TTL_MS = 10 * 60 * 1000
const GITHUB_AUTHORIZE_URL = 'https://github.com/login/oauth/authorize'
const GITHUB_TOKEN_URL = 'https://github.com/login/oauth/access_token'
const GITHUB_USER_URL = 'https://api.github.com/user'

export type AuthDeps = {
  db: Db
  clientId: string
  clientSecret: string
  /** 站点对外根地址；不填就按当前请求推导，回调地址必须与 GitHub 里注册的一致 */
  appBaseUrl?: string
  /** 替换 GitHub 的 HTTP 调用，测试用 */
  fetchImpl?: typeof fetch
}

export type AuthService = { router: Router; middleware: RequestHandler }

type GithubUser = { id: number; login: string; avatar_url?: string | null }

function sha256(token: string) {
  return createHash('sha256').update(token).digest('hex')
}

function readCookies(req: Request) {
  const out: Record<string, string> = {}
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const i = part.indexOf('=')
    if (i < 0) continue
    out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim())
  }
  return out
}

function baseUrl(req: Request, configured?: string) {
  if (configured) return configured.replace(/\/+$/, '')
  const proto = req.get('x-forwarded-proto')?.split(',')[0]?.trim() || req.protocol
  return `${proto}://${req.get('host')}`
}

function isSecure(req: Request, configured?: string) {
  return configured?.startsWith('https://') || req.get('x-forwarded-proto')?.split(',')[0]?.trim() === 'https'
}

function cookieOptions(req: Request, configured: string | undefined, maxAge: number) {
  return { httpOnly: true, sameSite: 'lax' as const, secure: isSecure(req, configured), path: '/', maxAge }
}

function unauthorized(res: Response) {
  res.status(401).json({ code: 1, status: 'error', message: '未登录' })
}

/** cookie 里是不透明随机串，库里存哈希；过期或吊销后自然失效 */
async function currentUser(db: Db, req: Request) {
  const token = readCookies(req)[SESSION_COOKIE]
  if (!token) return null
  const [row] = await db
    .select({ id: users.id, name: users.name, avatarUrl: users.avatarUrl })
    .from(authSessions)
    .innerJoin(users, eq(authSessions.userId, users.id))
    .where(and(eq(authSessions.tokenHash, sha256(token)), gt(authSessions.expiresAt, new Date())))
    .limit(1)
  return row ?? null
}

async function upsertGithubUser(db: Db, gh: GithubUser) {
  const githubId = String(gh.id)
  const [existing] = await db.select().from(users).where(eq(users.githubId, githubId)).limit(1)
  if (existing) {
    await db.update(users).set({ name: gh.login, avatarUrl: gh.avatar_url ?? null }).where(eq(users.id, existing.id))
    return existing.id
  }
  const [created] = await db
    .insert(users)
    .values({ name: gh.login, avatarUrl: gh.avatar_url ?? null, githubId })
    .returning()
  return created!.id
}

/** 第一个真实用户接管临时 local 用户留下的项目；已有其他真实用户就不再搬 */
async function claimLocalProjects(db: Db, userId: string) {
  const [local] = await db.select().from(users).where(eq(users.name, 'local')).limit(1)
  if (!local || local.id === userId) return
  const others = await db
    .select({ id: users.id })
    .from(users)
    .where(and(isNotNull(users.githubId), ne(users.id, userId)))
  if (others.length > 0) return
  await db.update(projects).set({ ownerId: userId }).where(eq(projects.ownerId, local.id))
}

/**
 * GitHub OAuth 登录：GitHub 只负责证明「你是谁」，用户与会话都建在 v-code 自己的库里。
 * /api/auth 下的四个接口不经过 requireAuth，其余 /api 接口都要带会话 cookie。
 */
export function createAuthService(deps: AuthDeps): AuthService {
  const { db, clientId, clientSecret, appBaseUrl, fetchImpl = fetch } = deps
  const router = Router()

  router.get('/github', (req, res) => {
    const state = randomBytes(24).toString('hex')
    res.cookie(STATE_COOKIE, state, cookieOptions(req, appBaseUrl, STATE_TTL_MS))
    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: `${baseUrl(req, appBaseUrl)}/api/auth/github/callback`,
      state,
      scope: 'read:user user:email',
    })
    res.redirect(`${GITHUB_AUTHORIZE_URL}?${params.toString()}`)
  })

  router.get('/github/callback', async (req, res) => {
    try {
      const expected = readCookies(req)[STATE_COOKIE]
      const returned = typeof req.query.state === 'string' ? req.query.state : ''
      res.clearCookie(STATE_COOKIE, { path: '/' })
      if (!expected || !returned || expected !== returned) throw new Error('state 不匹配')
      if (typeof req.query.error === 'string') throw new Error('用户拒绝授权')
      const code = typeof req.query.code === 'string' ? req.query.code : ''
      if (!code) throw new Error('缺少 code')

      const redirectUri = `${baseUrl(req, appBaseUrl)}/api/auth/github/callback`
      const tokenRes = await fetchImpl(GITHUB_TOKEN_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ client_id: clientId, client_secret: clientSecret, code, redirect_uri: redirectUri }),
      })
      const tokenJson = (await tokenRes.json()) as { access_token?: string; error?: string }
      if (!tokenRes.ok || !tokenJson.access_token) throw new Error(tokenJson.error ?? 'token 交换失败')

      const userRes = await fetchImpl(GITHUB_USER_URL, {
        headers: {
          authorization: `Bearer ${tokenJson.access_token}`,
          accept: 'application/vnd.github+json',
          'user-agent': 'v-code',
          'x-github-api-version': '2022-11-28',
        },
      })
      if (!userRes.ok) throw new Error('读取 GitHub 用户失败')
      const gh = (await userRes.json()) as GithubUser
      if (!gh.id || !gh.login) throw new Error('GitHub 用户数据不完整')

      const userId = await upsertGithubUser(db, gh)
      await claimLocalProjects(db, userId)

      const sessionToken = randomBytes(32).toString('hex')
      await db.insert(authSessions).values({
        tokenHash: sha256(sessionToken),
        userId,
        expiresAt: new Date(Date.now() + SESSION_TTL_MS),
      })
      res.cookie(SESSION_COOKIE, sessionToken, cookieOptions(req, appBaseUrl, SESSION_TTL_MS))
      res.redirect('/')
    } catch (err) {
      // 不把 code、token 或内部错误写进日志和跳转地址
      console.error('[auth] GitHub 回调失败', err instanceof Error ? err.message : 'unknown')
      res.redirect('/?auth_error=login_failed')
    }
  })

  router.get('/me', async (req, res, next) => {
    try {
      const user = await currentUser(db, req)
      if (!user) return unauthorized(res)
      sendSuccess(res, { user })
    } catch (err) {
      next(err)
    }
  })

  router.post('/logout', async (req, res, next) => {
    try {
      const token = readCookies(req)[SESSION_COOKIE]
      if (token) await db.delete(authSessions).where(eq(authSessions.tokenHash, sha256(token)))
      res.clearCookie(SESSION_COOKIE, { path: '/' })
      sendSuccess(res, { loggedOut: true })
    } catch (err) {
      next(err)
    }
  })

  const middleware: RequestHandler = async (req, res, next) => {
    try {
      const user = await currentUser(db, req)
      if (!user) return unauthorized(res)
      req.userId = user.id
      next()
    } catch (err) {
      next(err)
    }
  }

  return { router, middleware }
}
