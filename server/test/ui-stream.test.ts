import { readUIMessageStream, type UIMessage, type UIMessageChunk } from 'ai'
import { describe, expect, it } from 'vitest'
import type { AgentEvent } from '../src/agent-event.js'
import { mergeParts } from '../src/agent/message-writer.js'
import { UIMessageTranslator, type PartDelta, type UIChunk } from '../src/agent/ui-stream.js'

/** 用 AI SDK 官方的 readUIMessageStream 把我们产出的流还原成消息——这和前端 useChat 的处理方式一致 */
async function readWithAiSdk(chunks: UIChunk[]) {
  const stream = new ReadableStream<UIMessageChunk>({
    start(controller) {
      for (const c of chunks) controller.enqueue(c as UIMessageChunk)
      controller.close()
    },
  })
  const errors: string[] = []
  let message: UIMessage | undefined
  for await (const m of readUIMessageStream({ stream, onError: (e) => errors.push(String(e)) })) message = m
  return { message: message!, errors }
}

function translate(events: AgentEvent[]) {
  const t = new UIMessageTranslator('msg-1', { conversationId: 'c1' }, { conversationId: 'c1', threadId: 't1' })
  const chunks: UIChunk[] = [...t.begin()]
  const parts: PartDelta[] = []
  for (const e of events) {
    const out = t.push(e)
    chunks.push(...out.chunks)
    parts.push(...out.parts)
  }
  return { t, chunks, parts }
}

const typical: AgentEvent[] = [
  { type: 'session', sessionId: 's1' },
  { type: 'reasoning-delta', id: 'm1-b0', delta: '先' },
  { type: 'reasoning-delta', id: 'm1-b0', delta: '想想' },
  { type: 'text-delta', id: 'm1-b1', delta: '我来写' },
  { type: 'tool-call', toolCallId: 't1', toolName: 'Write', input: { file_path: 'a.txt' } },
  { type: 'tool-result', toolCallId: 't1', output: 'ok', isError: false },
  { type: 'tool-call', toolCallId: 't2', toolName: 'Bash', input: { command: 'false' } },
  { type: 'tool-result', toolCallId: 't2', output: 'exit 1', isError: true },
  { type: 'text-delta', id: 'm3-b0', delta: '完成' },
  { type: 'text-delta', id: 'm3-b0', delta: '了' },
  { type: 'usage', inputTokens: 10, outputTokens: 5, cacheReadTokens: 2 },
  { type: 'finish', reason: 'stop' },
]

describe('UIMessageTranslator', () => {
  it('produces a stream the AI SDK accepts, using tool-{name} parts like the source project', async () => {
    const { chunks } = translate(typical)
    const { message, errors } = await readWithAiSdk(chunks)

    expect(errors).toEqual([])
    expect(message.id).toBe('msg-1')
    // finish 块的 metadata 会被 AI SDK 合并进消息 metadata，前端据此拿到 threadId
    expect(message.metadata).toEqual({ conversationId: 'c1', threadId: 't1' })
    const types = message.parts.map((p) => p.type)
    expect(types).toEqual(['step-start', 'reasoning', 'text', 'tool-Write', 'step-start', 'tool-Bash', 'step-start', 'text'])
    expect(message.parts[3]).toMatchObject({ toolCallId: 't1', state: 'output-available', input: { file_path: 'a.txt' }, output: 'ok' })
    expect(message.parts[5]).toMatchObject({ state: 'output-error', errorText: 'exit 1' })
  })

  it('emits part deltas that merge into the same content the stream shows', () => {
    const { parts } = translate(typical)
    const merged = mergeParts([], parts) as Array<Record<string, unknown>>
    expect(merged).toEqual([
      { type: 'reasoning', text: '先想想' },
      { type: 'text', text: '我来写', id: 'm1-b1' },
      { type: 'tool-Write', toolCallId: 't1', toolName: 'Write', state: 'output-available', input: { file_path: 'a.txt' }, output: 'ok' },
      { type: 'tool-Bash', toolCallId: 't2', toolName: 'Bash', state: 'output-error', input: { command: 'false' }, output: 'exit 1' },
      { type: 'text', text: '完成了', id: 'm3-b0' },
    ])
  })

  it('collects usage, session id and success status', () => {
    const { t } = translate(typical)
    expect(t.result).toEqual({
      status: 'completed',
      emittedMeaningfulOutput: true,
      sessionId: 's1',
      usage: { inputTokens: 10, outputTokens: 5, cacheReadTokens: 2 },
    })
  })

  it('marks failure and forwards error text to the stream', async () => {
    const { t, chunks } = translate([
      { type: 'text-delta', id: 'a', delta: '半句' },
      { type: 'error', message: '网关超时' },
      { type: 'finish', reason: 'error' },
    ])
    expect(t.result).toMatchObject({ status: 'failed', error: '网关超时' })
    expect(chunks).toContainEqual({ type: 'error', errorText: '网关超时' })
    expect(chunks.at(-1)).toMatchObject({ type: 'finish', finishReason: 'error' })
    // AI SDK 收到 error 块不会中断流，而是交给 onError；前端 useChat 会据此把状态置为 error
    const { errors } = await readWithAiSdk(chunks)
    expect(errors).toEqual(['Error: 网关超时'])
  })

  it('closes every block it opens', () => {
    const { chunks } = translate(typical)
    const opened = chunks.flatMap((c) => (c.type === 'text-start' || c.type === 'reasoning-start' ? [c.id] : []))
    const closed = chunks.flatMap((c) => (c.type === 'text-end' || c.type === 'reasoning-end' ? [c.id] : []))
    expect(closed).toEqual(opened)
    expect(chunks.filter((c) => c.type === 'start-step').length).toBe(chunks.filter((c) => c.type === 'finish-step').length)
  })
})

describe('mergeParts (same rules as the source MessageRepository)', () => {
  it('appends text to the last part with the same id, otherwise starts a new one', () => {
    let parts = mergeParts([], [{ type: 'text', text: 'a', id: '1' }])
    parts = mergeParts(parts, [{ type: 'text', text: 'b', id: '1' }, { type: 'text', text: 'c', id: '2' }])
    expect(parts).toEqual([
      { type: 'text', text: 'ab', id: '1' },
      { type: 'text', text: 'c', id: '2' },
    ])
  })

  it('appends reasoning until a text or tool part interrupts it', () => {
    const parts = mergeParts(
      [{ type: 'reasoning', text: 'x' }],
      [
        { type: 'reasoning', text: 'y' },
        { type: 'text', text: 't', id: '1' },
        { type: 'reasoning', text: 'z' },
      ],
    )
    expect(parts).toEqual([
      { type: 'reasoning', text: 'xy' },
      { type: 'text', text: 't', id: '1' },
      { type: 'reasoning', text: 'z' },
    ])
  })

  it('folds a tool result into its call, and keeps an orphan result as its own part', () => {
    const parts = mergeParts(
      [{ type: 'tool-Bash', toolCallId: 't1', toolName: 'Bash', state: 'input-available', input: { command: 'ls' } }],
      [
        { type: 'tool-Bash', toolCallId: 't1', toolName: 'Bash', state: 'output-available', output: 'a', isResult: true },
        { type: 'tool-Read', toolCallId: 'tx', toolName: 'Read', state: 'output-available', output: 'b', isResult: true },
      ],
    )
    expect(parts[0]).toEqual({ type: 'tool-Bash', toolCallId: 't1', toolName: 'Bash', state: 'output-available', input: { command: 'ls' }, output: 'a' })
    expect(parts[1]).toMatchObject({ toolCallId: 'tx', isResult: true })
  })

  it('does not mutate its input', () => {
    const existing = [{ type: 'text', text: 'a', id: '1' }]
    mergeParts(existing, [{ type: 'text', text: 'b', id: '1' }])
    expect(existing[0]!.text).toBe('a')
  })
})
