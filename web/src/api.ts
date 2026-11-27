export type Health = { status: 'ok' | 'error'; db: 'ok' | 'error' }

export async function fetchHealth(signal?: AbortSignal): Promise<Health> {
  const res = await fetch('/api/health', { signal })
  if (res.status !== 200 && res.status !== 503) {
    throw new Error(`HTTP ${res.status}`)
  }
  return res.json()
}
