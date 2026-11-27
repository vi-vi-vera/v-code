import { parseAgentEventLine, type AgentEvent, type AgentRunInput } from '../agent-event.js'
import type { SandboxProvider } from '../sandbox/types.js'

export const RUNNER_ENTRY = '/opt/vcode-runner/dist/runner.mjs'

/** 传给 runner 进程的模型网关配置。只在这一次执行的进程环境里出现，不写入容器配置。 */
export type ModelGatewayEnv = {
  baseUrl: string
  authToken: string
}

export type RunAgentOptions = {
  sandbox: SandboxProvider
  projectId: string
  input: AgentRunInput
  gateway: ModelGatewayEnv
  signal?: AbortSignal
  /** runner 的 stderr（SDK 的调试和告警信息），默认丢弃 */
  onStderr?: (text: string) => void
}

/**
 * 在项目的沙箱里运行一次 AI，对外逐个产出 AgentEvent。
 *
 * - 请求通过 stdin 传入：提示词可能很长，也不应该出现在进程列表里
 * - 事件从 stdout 按行读取：一行一个 JSON；一行可能被拆成多段到达，需要自己拼接
 * - 无论 runner 怎么结束（正常、报错、被取消、崩溃），最后一定产出一个 finish 事件
 */
export async function* runAgent(options: RunAgentOptions): AsyncIterable<AgentEvent> {
  const { sandbox, projectId, input, gateway, signal, onStderr } = options
  let buffer = ''
  let finished = false
  let exitCode: number | null = null

  const env: Record<string, string> = {
    ANTHROPIC_BASE_URL: gateway.baseUrl,
    ANTHROPIC_AUTH_TOKEN: gateway.authToken,
    // 关掉与本次任务无关的后台请求（遥测、自动更新检查等）
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
  }

  for await (const chunk of sandbox.exec(projectId, `exec node ${RUNNER_ENTRY}`, {
    env,
    stdin: JSON.stringify(input),
    signal,
  })) {
    if (chunk.type === 'stderr') {
      onStderr?.(chunk.data)
      continue
    }
    if (chunk.type === 'exit') {
      exitCode = chunk.code
      continue
    }
    buffer += chunk.data
    let newline = buffer.indexOf('\n')
    while (newline !== -1) {
      const event = parseAgentEventLine(buffer.slice(0, newline))
      buffer = buffer.slice(newline + 1)
      if (event) {
        if (event.type === 'finish') finished = true
        yield event
      }
      newline = buffer.indexOf('\n')
    }
  }

  const last = parseAgentEventLine(buffer)
  if (last) {
    if (last.type === 'finish') finished = true
    yield last
  }

  if (!finished) {
    const reason = signal?.aborted ? 'cancelled' : `runner exited with code ${exitCode ?? 'unknown'}`
    yield { type: 'error', message: reason }
    yield { type: 'finish', reason: 'error' }
  }
}
