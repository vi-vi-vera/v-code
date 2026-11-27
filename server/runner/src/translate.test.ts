import { describe, expect, it } from 'vitest'
import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk'
import { ClaudeEventTranslator } from './translate.js'

// 测试只关心翻译用到的字段，用 as 构造最小样本
const msg = (m: unknown) => m as SDKMessage
const stream = (event: unknown) => msg({ type: 'stream_event', event })

describe('ClaudeEventTranslator', () => {
  it('turns streamed text and thinking into deltas with stable block ids', () => {
    const t = new ClaudeEventTranslator()
    expect(t.translate(stream({ type: 'message_start' }))).toEqual([])
    t.translate(stream({ type: 'content_block_start', index: 0 }))
    t.translate(stream({ type: 'content_block_start', index: 1 }))
    expect(t.translate(stream({ type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: '想' } })))
      .toEqual([{ type: 'reasoning-delta', id: 'm1-b0', delta: '想' }])
    expect(t.translate(stream({ type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: '好' } })))
      .toEqual([{ type: 'text-delta', id: 'm1-b1', delta: '好' }])

    t.translate(stream({ type: 'message_start' }))
    t.translate(stream({ type: 'content_block_start', index: 0 }))
    expect(t.translate(stream({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '的' } })))
      .toEqual([{ type: 'text-delta', id: 'm2-b0', delta: '的' }])
  })

  it('ignores signature and tool input deltas in the stream', () => {
    const t = new ClaudeEventTranslator()
    t.translate(stream({ type: 'message_start' }))
    expect(t.translate(stream({ type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'x' } }))).toEqual([])
    expect(t.translate(stream({ type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{' } }))).toEqual([])
  })

  it('emits tool calls from complete assistant messages only', () => {
    const t = new ClaudeEventTranslator()
    const out = t.translate(msg({
      type: 'assistant',
      message: { content: [
        { type: 'text', text: '我来写文件' },
        { type: 'tool_use', id: 'tu_1', name: 'Write', input: { file_path: 'a.txt', content: 'hi' } },
      ] },
    }))
    expect(out).toEqual([{ type: 'tool-call', toolCallId: 'tu_1', toolName: 'Write', input: { file_path: 'a.txt', content: 'hi' } }])
  })

  it('emits tool results from user messages, flattening content arrays', () => {
    const t = new ClaudeEventTranslator()
    expect(t.translate(msg({
      type: 'user',
      message: { content: [
        { type: 'tool_result', tool_use_id: 'tu_1', content: 'ok' },
        { type: 'tool_result', tool_use_id: 'tu_2', content: [{ type: 'text', text: 'line1' }, { type: 'image' }], is_error: true },
      ] },
    }))).toEqual([
      { type: 'tool-result', toolCallId: 'tu_1', output: 'ok', isError: false },
      { type: 'tool-result', toolCallId: 'tu_2', output: 'line1\n[image]', isError: true },
    ])
    expect(t.translate(msg({ type: 'user', message: { content: '纯文本输入' } }))).toEqual([])
  })

  it('emits resume state on init', () => {
    const t = new ClaudeEventTranslator()
    expect(t.translate(msg({ type: 'system', subtype: 'init', session_id: 's-1' })))
      .toEqual([{ type: 'resume-state', state: { sessionId: 's-1' } }])
  })

  it('emits usage and finish on success, error and finish on failure', () => {
    const t = new ClaudeEventTranslator()
    const usage = { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 3 }
    expect(t.translate(msg({ type: 'result', subtype: 'success', is_error: false, usage }))).toEqual([
      { type: 'usage', inputTokens: 10, outputTokens: 5, cacheReadTokens: 3 },
      { type: 'finish', reason: 'stop' },
    ])
    expect(t.translate(msg({ type: 'result', subtype: 'error_max_turns', is_error: true, usage: {}, errors: [] }))).toEqual([
      { type: 'usage', inputTokens: 0, outputTokens: 0, cacheReadTokens: 0 },
      { type: 'error', message: 'error_max_turns' },
      { type: 'finish', reason: 'error' },
    ])
  })
})
