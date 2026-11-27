import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto'
import { HttpError } from '../http.js'

/**
 * 会话记录回调接口用的 token。格式与源码一致：v1.<base64url(claims)>.<HMAC-SHA256 签名>
 *
 * 为什么需要它：沙箱里跑的是 AI 生成和执行的任意代码，不能把平台密钥交给它。
 * 这里只给 runner 一个“只能读写某个线程会话记录、12 小时后失效”的凭证。
 * 签名用的密钥只在后端，runner 无法伪造或修改 token 里的项目、线程。
 */

const VERSION = 'v1'
export const SESSION_STORE_TOKEN_HEADER = 'x-vcode-session-store-token'
export const DEFAULT_TOKEN_TTL_MS = 12 * 60 * 60 * 1000

export type SessionStoreClaims = {
  version: typeof VERSION
  projectId: string
  threadId: string
  userId: string
  exp: number
  nonce: string
}

export function createSessionStoreTokens(secret: string, ttlMs = DEFAULT_TOKEN_TTL_MS) {
  const sign = (payload: string) => createHmac('sha256', secret).update(payload).digest('base64url')
  const unauthorized = (message: string) => new HttpError(401, message)

  return {
    create(params: { projectId: string; threadId: string; userId: string }): string {
      const claims: SessionStoreClaims = { version: VERSION, ...params, exp: Date.now() + ttlMs, nonce: randomUUID() }
      const payload = Buffer.from(JSON.stringify(claims)).toString('base64url')
      return `${VERSION}.${payload}.${sign(payload)}`
    },

    verify(token: string | undefined): SessionStoreClaims {
      if (!token) throw unauthorized('missing session store token')
      const [version, payload, signature] = token.split('.')
      if (version !== VERSION || !payload || !signature) throw unauthorized('malformed session store token')

      // 用定长比较，避免通过响应时间逐字节猜出签名
      const expected = Buffer.from(sign(payload))
      const actual = Buffer.from(signature)
      if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
        throw unauthorized('invalid session store token signature')
      }

      let claims: SessionStoreClaims
      try {
        claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'))
      } catch {
        throw unauthorized('invalid session store token payload')
      }
      if (claims.version !== VERSION || !claims.projectId || !claims.threadId || !claims.userId || typeof claims.exp !== 'number') {
        throw unauthorized('invalid session store token claims')
      }
      if (Date.now() > claims.exp) throw unauthorized('session store token expired')
      return claims
    },
  }
}

export type SessionStoreTokens = ReturnType<typeof createSessionStoreTokens>
