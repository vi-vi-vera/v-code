import { useEffect, useState } from 'react'
import { fetchHealth, type Health } from './api'

type State = { kind: 'loading' } | { kind: 'done'; health: Health } | { kind: 'unreachable' }

export function App() {
  const [state, setState] = useState<State>({ kind: 'loading' })

  useEffect(() => {
    const controller = new AbortController()
    fetchHealth(controller.signal)
      .then((health) => setState({ kind: 'done', health }))
      .catch(() => {
        if (!controller.signal.aborted) setState({ kind: 'unreachable' })
      })
    return () => controller.abort()
  }, [])

  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-50">
      <div className="w-80 rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
        <h1 className="text-xl font-semibold text-slate-900">v-code</h1>
        <p className="mt-1 text-sm text-slate-500">AI 编码平台</p>
        <dl className="mt-6 space-y-3 text-sm">
          <StatusRow label="后端" ok={state.kind === 'done'} state={state} />
          <StatusRow label="数据库" ok={state.kind === 'done' && state.health.db === 'ok'} state={state} />
        </dl>
      </div>
    </main>
  )
}

function StatusRow({ label, ok, state }: { label: string; ok: boolean; state: State }) {
  const text = state.kind === 'loading' ? '检测中…' : ok ? '正常' : '异常'
  const color = state.kind === 'loading' ? 'bg-slate-300' : ok ? 'bg-emerald-500' : 'bg-red-500'
  return (
    <div className="flex items-center justify-between">
      <dt className="text-slate-600">{label}</dt>
      <dd className="flex items-center gap-2 text-slate-900">
        <span className={`h-2 w-2 rounded-full ${color}`} />
        {text}
      </dd>
    </div>
  )
}
