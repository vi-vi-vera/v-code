import { describe, expect, it } from 'vitest'
import type { Conversation } from '@/services/api/types'
import { flattenConversationMessages, getToolName, isToolPart } from './tools'

describe('flattenConversationMessages', () => {
  it('flattens conversations in order and fills conversationId into metadata', () => {
    const conversations = [
      {
        conversationId: 'c1',
        messages: [
          { id: 'u1', messageId: 'u1', role: 'user', parts: [{ type: 'text', text: '你好' }], metadata: null },
          { id: 'a1', messageId: 'a1', role: 'assistant', parts: [{ type: 'text', text: '在' }], metadata: { model: 'm' } },
        ],
      },
      { conversationId: 'c2', messages: [{ id: 'u2', messageId: 'u2', role: 'user', parts: [], metadata: null }] },
    ] as unknown as Conversation[]

    expect(flattenConversationMessages(conversations)).toEqual([
      { id: 'u1', role: 'user', parts: [{ type: 'text', text: '你好' }], metadata: { conversationId: 'c1' } },
      { id: 'a1', role: 'assistant', parts: [{ type: 'text', text: '在' }], metadata: { model: 'm', conversationId: 'c1' } },
      { id: 'u2', role: 'user', parts: [], metadata: { conversationId: 'c2' } },
    ])
    expect(flattenConversationMessages(undefined)).toEqual([])
  })
})

describe('tool parts', () => {
  it('recognises tool-{name} and dynamic-tool parts', () => {
    const toolPart = { type: 'tool-Bash', toolCallId: 't1', state: 'input-available', input: {} } as const
    const dynamicPart = { type: 'dynamic-tool', toolName: 'mcp__x', toolCallId: 't2', state: 'input-available', input: {} } as const
    expect(isToolPart(toolPart)).toBe(true)
    expect(isToolPart({ type: 'text', text: 'x' })).toBe(false)
    expect(getToolName(toolPart)).toBe('Bash')
    expect(getToolName(dynamicPart)).toBe('mcp__x')
  })
})
