import { describe, expect, it } from 'vitest'
import { buildSessionOptions, HttpClaudeSessionStore, SESSION_STORE_TOKEN_HEADER } from './session.js'

type Call = { url: string; headers: Record<string, string>; body: unknown }

function fakeFetch(responses: Array<{ status?: number; body?: unknown }>) {
  const calls: Call[] = []
  const impl = async (url: string, init: { headers: Record<string, string>; body: string }) => {
    calls.push({ url, headers: init.headers, body: JSON.parse(init.body) })
    const r = responses.shift() ?? {}
    const status = r.status ?? 200
    return { ok: status < 400, status, text: async () => (r.body === undefined ? '' : JSON.stringify(r.body)) }
  }
  return { calls, impl }
}

const key = { projectKey: '-workspace', sessionId: 's1' }

describe('HttpClaudeSessionStore', () => {
  it('posts each action to endpoint/action with the token header', async () => {
    const { calls, impl } = fakeFetch([
      { body: { ok: true } },
      { body: { entries: [{ type: 'user', uuid: 'u1' }] } },
      { body: { subkeys: ['agent-1'] } },
      { body: { sessions: [{ sessionId: 's1', mtime: 1 }] } },
      { body: { ok: true } },
    ])
    const store = new HttpClaudeSessionStore({ endpoint: 'http://host/api/x/', token: 'tok' }, impl)

    await store.append(key, [{ type: 'user', uuid: 'u1' }])
    expect(await store.load(key)).toEqual([{ type: 'user', uuid: 'u1' }])
    expect(await store.listSubkeys(key)).toEqual(['agent-1'])
    expect(await store.listSessions('-workspace')).toEqual([{ sessionId: 's1', mtime: 1 }])
    await store.delete(key)

    expect(calls.map((c) => c.url)).toEqual([
      'http://host/api/x/append',
      'http://host/api/x/load',
      'http://host/api/x/list-subkeys',
      'http://host/api/x/list-sessions',
      'http://host/api/x/delete',
    ])
    expect(calls.every((c) => c.headers[SESSION_STORE_TOKEN_HEADER] === 'tok')).toBe(true)
    expect(calls[0]!.body).toEqual({ key, entries: [{ type: 'user', uuid: 'u1' }] })
    expect(calls[3]!.body).toEqual({ projectKey: '-workspace' })
  })

  it('skips empty appends and maps a missing transcript to null', async () => {
    const { calls, impl } = fakeFetch([{ body: { entries: null } }])
    const store = new HttpClaudeSessionStore({ endpoint: 'http://h', token: 't' }, impl)
    await store.append(key, [])
    expect(await store.load(key)).toBeNull()
    expect(calls).toHaveLength(1)
  })

  it('throws with the server message so the SDK can retry', async () => {
    const { impl } = fakeFetch([{ status: 401, body: { code: 1, status: 'error', message: 'token expired' } }])
    const store = new HttpClaudeSessionStore({ endpoint: 'http://h', token: 't' }, impl)
    await expect(store.append(key, [{ type: 'x' }])).rejects.toThrow('Claude SessionStore append failed: token expired')
  })

  it('rejects an incomplete config', () => {
    expect(() => new HttpClaudeSessionStore({ endpoint: '', token: 't' })).toThrow()
  })
})

describe('buildSessionOptions', () => {
  const store = { endpoint: 'http://h', token: 't' }

  it('resumes when a session id is given', () => {
    const o = buildSessionOptions({ prompt: 'p', model: 'm', sessionStore: store, resumeSessionId: 's1' })
    expect(o.resume).toBe('s1')
    expect(o.continue).toBeUndefined()
    expect(o.sessionStore).toBeInstanceOf(HttpClaudeSessionStore)
  })

  it('continues the latest session when asked', () => {
    expect(buildSessionOptions({ prompt: 'p', model: 'm', sessionStore: store, continueSession: true })).toMatchObject({ continue: true })
  })

  it('starts fresh without a store', () => {
    expect(buildSessionOptions({ prompt: 'p', model: 'm' })).toEqual({})
  })
})
