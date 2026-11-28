import type { AgentEvent } from '../agent-event.js'

/**
 * 把 runner 的 AgentEvent 转成 Vercel AI SDK 的 UI 消息流（UIMessageChunk），
 * 同时产出需要增量写入数据库的 part 片段（交给 message-writer 按源码规则合并）。
 *
 * 为什么要转换：前端用 AI SDK 的 useChat 接收和渲染消息，它只认 UIMessageChunk 这套格式。
 *
 * 与源码保持一致的地方：
 * - 工具 part 用 tool-{工具名} 的写法（流里不带 dynamic，落库 type 为 `tool-Bash` 这种）
 * - 工具输出转成字符串
 * - start 块带 messageMetadata（conversationId、sessionId），finish 块带 messageMetadata（conversationId、threadId）
 */

export type UIChunk =
  | { type: 'start'; messageId: string; messageMetadata?: Record<string, unknown> }
  | { type: 'start-step' }
  | { type: 'finish-step' }
  | { type: 'text-start' | 'text-end' | 'reasoning-start' | 'reasoning-end'; id: string }
  | { type: 'text-delta' | 'reasoning-delta'; id: string; delta: string }
  | { type: 'tool-input-available'; toolCallId: string; toolName: string; input: unknown }
  | { type: 'tool-output-available'; toolCallId: string; output: string }
  | { type: 'tool-output-error'; toolCallId: string; errorText: string }
  | { type: 'error'; errorText: string }
  | { type: 'finish'; finishReason: 'stop' | 'error'; messageMetadata?: Record<string, unknown> }

/**
 * 写库用的 part 片段（与源码 runner-event-processor 产出的 messageParts 一致）：
 * - text：同一 id 的多段会被合并成一段
 * - reasoning：连续的思考会被合并
 * - 工具：先写调用（带 input），结果回来时带 isResult，合并到对应调用上
 */
export type PartDelta =
  | { type: 'text'; text: string; id: string }
  | { type: 'reasoning'; text: string }
  | { type: `tool-${string}`; toolCallId: string; toolName: string; state: 'input-available'; input: unknown }
  | {
      type: `tool-${string}`
      toolCallId: string
      toolName: string
      state: 'output-available' | 'output-error'
      output: string
      isResult: true
    }

export type TranslatorResult = {
  status: 'completed' | 'failed'
  error?: string
  usage?: { inputTokens: number; outputTokens: number; cacheReadTokens: number }
  sessionId?: string
  /** 是否已经产出过有意义的内容（文字、思考、工具）；用于判断 resume 失败能否降级重试 */
  emittedMeaningfulOutput: boolean
}

export type Translated = { chunks: UIChunk[]; parts: PartDelta[] }

export class UIMessageTranslator {
  readonly result: TranslatorResult = { status: 'completed', emittedMeaningfulOutput: false }

  private openBlock: { kind: 'text' | 'reasoning'; id: string } | null = null
  private stepOpen = false
  private toolNames = new Map<string, string>()
  private errors: string[] = []

  constructor(
    private readonly messageId: string,
    private readonly metadata?: Record<string, unknown>,
    private readonly finishMetadata?: Record<string, unknown>,
  ) {}

  begin(): UIChunk[] {
    return [{ type: 'start', messageId: this.messageId, ...(this.metadata ? { messageMetadata: this.metadata } : {}) }]
  }

  push(event: AgentEvent): Translated {
    switch (event.type) {
      case 'text-delta':
      case 'reasoning-delta': {
        this.result.emittedMeaningfulOutput = true
        const kind = event.type === 'text-delta' ? 'text' : 'reasoning'
        const part: PartDelta = kind === 'text' ? { type: 'text', text: event.delta, id: event.id } : { type: 'reasoning', text: event.delta }
        return { chunks: this.delta(kind, event.id, event.delta), parts: [part] }
      }

      case 'tool-call': {
        this.result.emittedMeaningfulOutput = true
        this.toolNames.set(event.toolCallId, event.toolName)
        const chunks = [
          ...this.closeBlock(),
          ...this.ensureStep(),
          { type: 'tool-input-available' as const, toolCallId: event.toolCallId, toolName: event.toolName, input: event.input },
        ]
        return {
          chunks,
          parts: [
            { type: `tool-${event.toolName}`, toolCallId: event.toolCallId, toolName: event.toolName, state: 'input-available', input: event.input },
          ],
        }
      }

      case 'tool-result': {
        const toolName = this.toolNames.get(event.toolCallId) ?? 'unknown'
        const state = event.isError ? 'output-error' : 'output-available'
        const chunk: UIChunk = event.isError
          ? { type: 'tool-output-error', toolCallId: event.toolCallId, errorText: event.output }
          : { type: 'tool-output-available', toolCallId: event.toolCallId, output: event.output }
        // 工具结果回来，意味着模型的这一步（一次回复）结束了，下一段输出属于新的一步
        return {
          chunks: [chunk, ...this.closeStep()],
          parts: [{ type: `tool-${toolName}`, toolCallId: event.toolCallId, toolName, state, output: event.output, isResult: true }],
        }
      }

      case 'usage':
        this.result.usage = { inputTokens: event.inputTokens, outputTokens: event.outputTokens, cacheReadTokens: event.cacheReadTokens }
        return { chunks: [], parts: [] }

      case 'session':
        this.result.sessionId = event.sessionId
        return { chunks: [], parts: [] }

      case 'error':
        this.errors.push(event.message)
        return { chunks: [{ type: 'error', errorText: event.message }], parts: [] }

      case 'finish': {
        const failed = event.reason === 'error'
        this.result.status = failed ? 'failed' : 'completed'
        if (failed) this.result.error = this.errors.join('; ') || 'unknown error'
        const finish: UIChunk = {
          type: 'finish',
          finishReason: failed ? 'error' : 'stop',
          ...(this.finishMetadata ? { messageMetadata: this.finishMetadata } : {}),
        }
        return { chunks: [...this.closeBlock(), ...this.closeStep(), finish], parts: [] }
      }
    }
  }

  private delta(kind: 'text' | 'reasoning', id: string, delta: string): UIChunk[] {
    const out: UIChunk[] = []
    if (!this.openBlock || this.openBlock.id !== id || this.openBlock.kind !== kind) {
      out.push(...this.closeBlock(), ...this.ensureStep())
      this.openBlock = { kind, id }
      out.push({ type: `${kind}-start`, id })
    }
    out.push({ type: `${kind}-delta`, id, delta })
    return out
  }

  private closeBlock(): UIChunk[] {
    if (!this.openBlock) return []
    const { kind, id } = this.openBlock
    this.openBlock = null
    return [{ type: `${kind}-end`, id }]
  }

  private ensureStep(): UIChunk[] {
    if (this.stepOpen) return []
    this.stepOpen = true
    return [{ type: 'start-step' }]
  }

  private closeStep(): UIChunk[] {
    if (!this.stepOpen) return []
    this.stepOpen = false
    return [...this.closeBlock(), { type: 'finish-step' }]
  }
}
