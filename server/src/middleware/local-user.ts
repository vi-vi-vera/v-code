import { eq } from 'drizzle-orm'
import type { RequestHandler } from 'express'
import type { Db } from '../db/client.js'
import { users } from '../db/schema.js'

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      userId: string
    }
  }
}

const LOCAL_USER_NAME = 'local'

/**
 * 临时的身份中间件：登录功能（路线图第 9 步）完成之前，所有请求都当作同一个本地用户。
 * 第一次调用时自动创建这个用户。以后换成真正的登录，只需要替换这个中间件。
 */
export function localUser(db: Db): RequestHandler {
  let cached: string | undefined
  return async (req, _res, next) => {
    if (!cached) {
      const existing = await db.query.users.findFirst({ where: eq(users.name, LOCAL_USER_NAME) })
      cached = existing?.id ?? (await db.insert(users).values({ name: LOCAL_USER_NAME }).returning())[0]!.id
    }
    req.userId = cached
    next()
  }
}
