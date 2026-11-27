import { Router, type Request } from 'express'
import { z } from 'zod'
import { parseBody } from '../http.js'
import type { SessionKey, SessionStoreRepository, SessionStoreScope } from './repository.js'
import { SESSION_STORE_TOKEN_HEADER, type SessionStoreTokens } from './token.js'

/**
 * 沙箱里 runner 的 HttpClaudeSessionStore 回调的接口：
 *   POST /api/agent/sandbox/claude-session-store/{append,load,list-subkeys,list-sessions,delete}
 * 路径、请求体、响应体都与源码一致（只是 token 请求头换了名字）。
 *
 * 不经过本地用户中间件：调用方是沙箱，身份完全由 token 决定。
 */

const sessionKey = z.object({
  projectKey: z.string().min(1),
  sessionId: z.string().min(1),
  subpath: z.string().nullish(),
})

const schemas = {
  append: z.object({ key: sessionKey, entries: z.array(z.record(z.string(), z.unknown())) }),
  load: z.object({ key: sessionKey }),
  listSubkeys: z.object({ key: sessionKey.pick({ projectKey: true, sessionId: true }) }),
  listSessions: z.object({ projectKey: z.string().min(1) }),
  delete: z.object({ key: sessionKey }),
}

function normalizeKey(key: z.infer<typeof sessionKey>): SessionKey {
  return { projectKey: key.projectKey, sessionId: key.sessionId, ...(key.subpath != null ? { subpath: key.subpath } : {}) }
}

export function createSessionStoreRouter(repo: SessionStoreRepository, tokens: SessionStoreTokens) {
  const router = Router()

  function scopeOf(req: Request): SessionStoreScope {
    const header = req.headers[SESSION_STORE_TOKEN_HEADER]
    const bearer = req.headers.authorization?.startsWith('Bearer ') ? req.headers.authorization.slice(7) : undefined
    const claims = tokens.verify((Array.isArray(header) ? header[0] : header)?.trim() || bearer?.trim())
    return { projectId: claims.projectId, threadId: claims.threadId }
  }

  router.post('/append', async (req, res) => {
    const scope = scopeOf(req)
    const body = parseBody(schemas.append, req.body)
    await repo.append(scope, normalizeKey(body.key), body.entries)
    res.json({ ok: true })
  })

  router.post('/load', async (req, res) => {
    const scope = scopeOf(req)
    const body = parseBody(schemas.load, req.body)
    res.json({ entries: await repo.load(scope, normalizeKey(body.key)) })
  })

  router.post('/list-subkeys', async (req, res) => {
    const scope = scopeOf(req)
    const body = parseBody(schemas.listSubkeys, req.body)
    res.json({ subkeys: await repo.listSubkeys(scope, body.key) })
  })

  router.post('/list-sessions', async (req, res) => {
    const scope = scopeOf(req)
    const body = parseBody(schemas.listSessions, req.body)
    res.json({ sessions: await repo.listSessions(scope, body.projectKey) })
  })

  router.post('/delete', async (req, res) => {
    const scope = scopeOf(req)
    const body = parseBody(schemas.delete, req.body)
    await repo.delete(scope, normalizeKey(body.key))
    res.json({ ok: true })
  })

  return router
}
