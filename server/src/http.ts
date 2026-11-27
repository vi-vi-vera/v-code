import type { ErrorRequestHandler, RequestHandler, Response } from 'express'
import { z } from 'zod'

/**
 * 统一的响应格式，与源码一致：
 *   成功：{ code: 0, status: 'success', data?, message? }
 *   失败：{ code: 1, status: 'error', message, data? }
 * 前端靠 HTTP 状态码和 code 判断成败；聊天流（SSE）和沙箱回调接口不使用这个包装。
 */

export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly data?: unknown,
  ) {
    super(message)
  }
}

export function sendSuccess(res: Response, data?: unknown, options: { status?: number; message?: string } = {}) {
  res.status(options.status ?? 200).json({
    code: 0,
    status: 'success',
    ...(options.message ? { message: options.message } : {}),
    ...(data !== undefined ? { data } : {}),
  })
}

function sendError(res: Response, status: number, message: string, data?: unknown) {
  res.status(status).json({ code: 1, status: 'error', message, ...(data !== undefined ? { data } : {}) })
}

/** 用 zod 校验请求体；不合法时返回 400，并带上具体哪个字段有问题 */
export function parseBody<T extends z.ZodType>(schema: T, body: unknown): z.infer<T> {
  const result = schema.safeParse(body)
  if (!result.success) throw new HttpError(400, z.prettifyError(result.error))
  return result.data
}

export const notFoundHandler: RequestHandler = (req, res) => {
  sendError(res, 404, `Route ${req.method} ${req.originalUrl} not found`)
}

export const errorHandler: ErrorRequestHandler = (err, _req, res, _next) => {
  if (res.headersSent) {
    console.error(err)
    res.end()
    return
  }
  if (err instanceof HttpError) {
    sendError(res, err.status, err.message, err.data)
    return
  }
  // express.json() 解析失败
  if (err?.type === 'entity.parse.failed') {
    sendError(res, 400, 'Request body is not valid JSON')
    return
  }
  console.error(err)
  sendError(res, 500, 'Internal Server Error')
}
