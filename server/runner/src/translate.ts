import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk'
import type { AgentEvent } from '../../src/agent-event.js'

/**
 * 把 Claude Agent SDK 的消息翻译成平台中立的 AgentEvent。
 *
 * 文字和思考过程从 stream_event（逐字增量）里取，保证实时；
 * 工具调用从完整的 assistant 消息里取，此时参数已经完整；
 * 工具结果从 user 消息里取（SDK 把工具执行结果当作“用户”发回给模型）。
 *
 * 这是有状态的：需要记住每个内容块的序号对应哪个 id。每次对话新建一个实例。
 */
export class ClaudeEventTranslator {
  private blockIds = new Map<number, string>()
  private messageCount = 0

  translate(msg: SDKMessage): AgentEvent[] {
    switch (msg.type) {
      case 'stream_event':
        return this.fromStreamEvent(msg.event)
      case 'assistant':
        return msg.message.content.flatMap((block): AgentEvent[] =>
          block.type === 'tool_use'
            ? [{ type: 'tool-call', toolCallId: block.id, toolName: block.name, input: block.input }]
            : [],
        )
      case 'user':
        return this.fromUserMessage(msg.message.content)
      case 'system':
        return msg.subtype === 'init' ? [{ type: 'resume-state', state: { sessionId: msg.session_id } }] : []
      case 'result': {
        const usage = msg.usage
        const events: AgentEvent[] = [
          {
            type: 'usage',
            inputTokens: usage.input_tokens ?? 0,
            outputTokens: usage.output_tokens ?? 0,
            cacheReadTokens: usage.cache_read_input_tokens ?? 0,
          },
        ]
        if (msg.subtype === 'success' && !msg.is_error) {
          events.push({ type: 'finish', reason: 'stop' })
        } else {
          const detail = 'errors' in msg && msg.errors.length > 0 ? msg.errors.join('; ') : msg.subtype
          events.push({ type: 'error', message: detail }, { type: 'finish', reason: 'error' })
        }
        return events
      }
      default:
        return []
    }
  }

  private fromStreamEvent(event: Extract<SDKMessage, { type: 'stream_event' }>['event']): AgentEvent[] {
    if (event.type === 'message_start') {
      this.messageCount += 1
      this.blockIds.clear()
      return []
    }
    if (event.type === 'content_block_start') {
      this.blockIds.set(event.index, `m${this.messageCount}-b${event.index}`)
      return []
    }
    if (event.type === 'content_block_delta') {
      const id = this.blockIds.get(event.index) ?? `m${this.messageCount}-b${event.index}`
      if (event.delta.type === 'text_delta') return [{ type: 'text-delta', id, delta: event.delta.text }]
      if (event.delta.type === 'thinking_delta') return [{ type: 'reasoning-delta', id, delta: event.delta.thinking }]
    }
    return []
  }

  private fromUserMessage(content: unknown): AgentEvent[] {
    if (!Array.isArray(content)) return []
    return content.flatMap((block): AgentEvent[] => {
      if (block?.type !== 'tool_result') return []
      return [
        {
          type: 'tool-result',
          toolCallId: String(block.tool_use_id),
          output: stringifyToolOutput(block.content),
          isError: block.is_error === true,
        },
      ]
    })
  }
}

function stringifyToolOutput(content: unknown): string {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content
      .map((part) => (part?.type === 'text' ? String(part.text) : `[${String(part?.type ?? 'unknown')}]`))
      .join('\n')
  }
  return content == null ? '' : JSON.stringify(content)
}
