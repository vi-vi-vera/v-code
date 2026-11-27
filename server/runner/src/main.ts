import { query } from '@anthropic-ai/claude-agent-sdk'
import type { AgentEvent, AgentRunInput } from '../../src/agent-event.js'
import { ClaudeEventTranslator } from './translate.js'

const WORKSPACE = process.env.VCODE_WORKSPACE ?? '/workspace'

function emit(event: AgentEvent) {
  process.stdout.write(JSON.stringify(event) + '\n')
}

async function readInput(): Promise<AgentRunInput> {
  const chunks: Buffer[] = []
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer)
  const input = JSON.parse(Buffer.concat(chunks).toString('utf8')) as AgentRunInput
  if (typeof input.prompt !== 'string' || typeof input.model !== 'string') {
    throw new Error('invalid input: prompt and model are required')
  }
  return input
}

function resumeSessionId(state: unknown): string | undefined {
  if (state && typeof state === 'object' && 'sessionId' in state && typeof state.sessionId === 'string') {
    return state.sessionId
  }
  return undefined
}

async function main() {
  const input = await readInput()
  const translator = new ClaudeEventTranslator()
  const abortController = new AbortController()
  process.once('SIGTERM', () => abortController.abort())

  let finished = false
  for await (const message of query({
    prompt: input.prompt,
    options: {
      cwd: WORKSPACE,
      model: input.model,
      resume: resumeSessionId(input.resumeState),
      abortController,
      includePartialMessages: true,
      // 沙箱本身就是隔离边界，在里面放行所有工具，不再逐个询问
      permissionMode: 'bypassPermissions',
      allowDangerouslySkipPermissions: true,
      // 不读取容器里的用户/项目级配置，行为只由这里的参数决定
      settingSources: [],
      stderr: (data) => process.stderr.write(data),
    },
  })) {
    for (const event of translator.translate(message)) {
      if (event.type === 'finish') finished = true
      emit(event)
    }
  }
  if (!finished) emit({ type: 'finish', reason: abortController.signal.aborted ? 'error' : 'stop' })
}

main().catch((err: unknown) => {
  emit({ type: 'error', message: err instanceof Error ? err.message : String(err) })
  emit({ type: 'finish', reason: 'error' })
  process.exitCode = 1
})
