import { query } from '@anthropic-ai/claude-agent-sdk'
import type { AgentEvent, AgentRunInput } from '../../src/agent-event.js'
import { previewSystemPrompt } from './project-rules.js'
import { buildSessionOptions } from './session.js'
import { buildToolOptions } from './tools.js'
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
  if (input.resumeSessionId && input.continueSession) {
    throw new Error('invalid input: resumeSessionId and continueSession are mutually exclusive')
  }
  return input
}

async function main() {
  const input = await readInput()
  const translator = new ClaudeEventTranslator()
  const abortController = new AbortController()
  process.once('SIGTERM', () => abortController.abort())
  // 本轮勾选的 Skill 先落盘，MCP 配置与 settingSources 由这里决定
  const toolOptions = await buildToolOptions(input)

  let finishEvent: AgentEvent | undefined
  for await (const message of query({
    prompt: input.prompt,
    options: {
      cwd: WORKSPACE,
      model: input.model,
      ...buildSessionOptions(input),
      ...toolOptions,
      abortController,
      includePartialMessages: true,
      // 让 AI 按平台约定生成可预览的项目（固定 index.html、相对路径、.vcode.json 模板）
      systemPrompt: previewSystemPrompt(),
      // 沙箱本身就是隔离边界，在里面放行所有工具，不再逐个询问
      permissionMode: 'bypassPermissions',
      allowDangerouslySkipPermissions: true,
      stderr: (data) => process.stderr.write(data),
    },
  })) {
    if (message.type === 'system' && message.subtype === 'init') emit({ type: 'session', sessionId: message.session_id })
    for (const event of translator.translate(message)) {
      if (event.type === 'finish') finishEvent = event
      else emit(event)
    }
  }
  emit(finishEvent ?? { type: 'finish', reason: abortController.signal.aborted ? 'error' : 'stop' })
}

main().catch((err: unknown) => {
  emit({ type: 'error', message: err instanceof Error ? err.message : String(err) })
  emit({ type: 'finish', reason: 'error' })
  process.exitCode = 1
})
