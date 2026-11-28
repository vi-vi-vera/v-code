import { describe, expect, it } from 'vitest'
import type { ChatMessage, Conversation } from '@/services/api/types'
import {
  buildToolDiff,
  flattenConversationMessages,
  formatDuration,
  getToolCommand,
  getToolFilePath,
  getToolInput,
  getToolName,
  getToolOutputText,
  groupConsecutiveExplorationTools,
  groupFileToolParts,
  isToolPart,
} from './tools'

type Part = ChatMessage['parts'][number]
const part = (value: Record<string, unknown>) => value as unknown as Part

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

  it('reads Claude SDK tool input, command, path and string output', () => {
    const write = part({
      type: 'tool-Write',
      toolCallId: 't1',
      state: 'output-available',
      input: { file_path: '/workspace/src/a.ts', content: 'const a = 1\n' },
      output: 'File created',
    })
    expect(getToolInput(write).filePath).toBe('/workspace/src/a.ts')
    expect(getToolFilePath(write)).toBe('/workspace/src/a.ts')
    expect(getToolCommand(part({ type: 'tool-Bash', input: { command: 'pnpm test' } }))).toBe('pnpm test')
    expect(getToolOutputText(write)).toBe('File created')
    expect(getToolOutputText(part({ type: 'tool-Bash', output: [{ text: 'ok' }] }))).toBe('ok')
    expect(getToolOutputText(part({ type: 'tool-Bash' }))).toBe('')
  })

  it('groups consecutive exploration tools and file parts by toolCallId', () => {
    const read1 = part({ type: 'tool-Read', toolCallId: 't1', input: { file_path: '/a.ts' } })
    const grep = part({ type: 'tool-Grep', toolCallId: 't2', input: { pattern: 'foo' } })
    const text = part({ type: 'text', text: '说明' })
    const write = part({ type: 'tool-Write', toolCallId: 't3', input: { file_path: '/a.ts' } })
    const parts = [read1, grep, text, write, write]
    expect(groupConsecutiveExplorationTools(parts)).toEqual([{ startIndex: 0, parts: [read1, grep] }])
    expect(groupFileToolParts(parts)).toEqual([{ startIndex: 3, parts: [write, write] }])
  })

  it('turns Write/Edit inputs into addition and deletion lines', () => {
    const write = part({ type: 'tool-Write', toolCallId: 't1', state: 'output-available', input: { file_path: '/a.ts', content: 'const a = 1\nconst b = 2\n' } })
    const diff = buildToolDiff([write])
    expect(diff.filePath).toBe('/a.ts')
    expect(diff.additions).toBe(2)
    expect(diff.deletions).toBe(0)
    expect(diff.lines).toEqual([
      { type: 'addition', text: 'const a = 1' },
      { type: 'addition', text: 'const b = 2' },
    ])
    expect(diff.isRunning).toBe(false)

    const edit = part({
      type: 'tool-Edit',
      toolCallId: 't2',
      state: 'output-error',
      input: { file_path: '/a.ts', old_string: 'const a = 1\n', new_string: 'const a = 3\n' },
    })
    const editDiff = buildToolDiff([edit])
    expect(editDiff.additions).toBe(1)
    expect(editDiff.deletions).toBe(1)
    expect(editDiff.isFailed).toBe(true)
  })
})

describe('formatDuration', () => {
  it('uses the source formatting rules (1s minimum, then m+s)', () => {
    expect(formatDuration(0)).toBe('1s')
    expect(formatDuration(2500)).toBe('3s')
    expect(formatDuration(12500)).toBe('13s')
    expect(formatDuration(65000)).toBe('1m5s')
  })
})
