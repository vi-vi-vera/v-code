import { describe, expect, it, vi } from 'vitest'
import { request } from './baseClient'
import { APIError } from './types'

describe('request (unwraps the {code,status,data} envelope like the source baseClient)', () => {
  it('returns data when code is 0', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ code: 0, status: 'success', data: { a: 1 } })))
    await expect(request('/api/x')).resolves.toEqual({ a: 1 })
  })

  it('throws APIError with the backend message when code is not 0', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ code: 1, status: 'error', message: 'Project not found' }, { status: 404 })))
    const err = await request('/api/x').catch((e: unknown) => e)
    expect(err).toBeInstanceOf(APIError)
    expect(err).toMatchObject({ message: 'Project not found', code: '1', status: 404 })
  })

  it('throws HTTP_ERROR for a non-JSON failure', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('Bad Gateway', { status: 502 })))
    await expect(request('/api/x')).rejects.toMatchObject({ code: 'HTTP_ERROR', status: 502 })
  })

  it('sends JSON bodies and query strings', async () => {
    const fetchMock = vi.fn(async () => Response.json({ code: 0, status: 'success', data: null }))
    vi.stubGlobal('fetch', fetchMock)
    await request('/api/projects', { method: 'POST', body: { prompt: 'hi' }, query: { limit: 5, skip: undefined } })
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/projects?limit=5',
      expect.objectContaining({ method: 'POST', body: '{"prompt":"hi"}', headers: { 'content-type': 'application/json' } }),
    )
  })
})
