import { describe, expect, it } from 'vitest'
import { parseAgentEventLine } from '../src/agent-event.js'

describe('parseAgentEventLine', () => {
  it('parses a json event line', () => {
    expect(parseAgentEventLine('{"type":"text-delta","id":"a","delta":"hi"}\n')).toEqual({
      type: 'text-delta',
      id: 'a',
      delta: 'hi',
    })
  })

  it('ignores blank lines, non-json and json without type', () => {
    expect(parseAgentEventLine('   ')).toBeNull()
    expect(parseAgentEventLine('npm warn something')).toBeNull()
    expect(parseAgentEventLine('{"foo":1}')).toBeNull()
    expect(parseAgentEventLine('[1,2]')).toBeNull()
  })
})
