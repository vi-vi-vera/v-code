import { APIError, UNAUTHORIZED_EVENT, type APIResponse } from './types'

/** API 地址前缀。开发时走 Vite 代理（同源），所以默认为空 */
const BASE_URL: string = import.meta.env.VITE_API_BASE_URL ?? ''
const DEFAULT_TIMEOUT_MS = 30_000

export function buildURL(path: string, query?: Record<string, string | number | undefined>) {
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(query ?? {})) {
    if (value !== undefined) params.set(key, String(value))
  }
  const qs = params.toString()
  return `${BASE_URL}${path}${qs ? `?${qs}` : ''}`
}

type RequestOptions = {
  method?: 'GET' | 'POST' | 'PATCH' | 'DELETE'
  body?: unknown
  query?: Record<string, string | number | undefined>
}

/**
 * 发请求并解包后端的统一响应（对应源码 baseClient.handleResponse）：
 * code === 0 返回 data；否则抛 APIError（message 取后端 message）。
 */
export async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), DEFAULT_TIMEOUT_MS)
  let response: Response
  try {
    response = await fetch(buildURL(path, options.query), {
      method: options.method ?? 'GET',
      headers: options.body !== undefined ? { 'content-type': 'application/json' } : undefined,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      // 同源时默认就会带 cookie；配了跨域 API 地址时这一句也必须保留
      credentials: 'include',
      signal: controller.signal,
    })
  } catch (err) {
    if (controller.signal.aborted) throw new APIError('Request timeout', 'TIMEOUT', 408)
    throw new APIError(err instanceof Error ? err.message : String(err), 'NETWORK_ERROR')
  } finally {
    clearTimeout(timer)
  }

  // 会话失效：广播事件让 App 切回登录页。/api/auth/* 自己处理 401，避免死循环
  if (response.status === 401 && !path.startsWith('/api/auth/')) {
    window.dispatchEvent(new Event(UNAUTHORIZED_EVENT))
  }

  if (!response.headers.get('content-type')?.includes('application/json')) {
    const text = await response.text()
    if (!response.ok) throw new APIError(text || 'Request failed', 'HTTP_ERROR', response.status)
    return text as T
  }

  const payload = (await response.json()) as APIResponse<T>
  if (payload.code !== 0) {
    throw new APIError(payload.message || payload.status || 'Request failed', String(payload.code), response.status, payload)
  }
  return payload.data
}
