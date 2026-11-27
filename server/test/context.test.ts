import { describe, expect, it } from 'vitest'
import { buildPromptWithHistory, isResumeInitializationFailure, resolveContext, trimHistory } from '../src/agent/context.js'

describe('resolveContext', () => {
  it('follows the source decision table', () => {
    expect(resolveContext({ providerThreadId: 's1', hasMainTranscript: true, hasPreviousConversation: true })).toEqual({
      source: 'claude_resume',
      resumeSessionId: 's1',
      clearPointer: false,
    })
    expect(resolveContext({ providerThreadId: null, hasMainTranscript: true, hasPreviousConversation: true })).toEqual({
      source: 'claude_continue',
      continueSession: true,
      clearPointer: false,
    })
    expect(resolveContext({ providerThreadId: 's1', hasMainTranscript: false, hasPreviousConversation: true })).toEqual({
      source: 'thread_history',
      clearPointer: true,
    })
    expect(resolveContext({ providerThreadId: null, hasMainTranscript: false, hasPreviousConversation: false })).toEqual({
      source: 'fresh',
      clearPointer: false,
    })
  })
})

describe('isResumeInitializationFailure', () => {
  it('matches session related errors only before any output', () => {
    expect(isResumeInitializationFailure('No conversation found with session ID: x', false)).toBe(true)
    expect(isResumeInitializationFailure('Claude SessionStore load failed: HTTP 500', false)).toBe(true)
    expect(isResumeInitializationFailure('No conversation found', true)).toBe(false)
    expect(isResumeInitializationFailure('rate limited', false)).toBe(false)
  })
})

describe('history prompt', () => {
  const turn = (n: number) => [
    { role: 'user', parts: [{ type: 'text', text: `问题${n}` }] },
    { role: 'assistant', parts: [{ type: 'reasoning', text: '想' }, { type: 'text', text: `回答${n}` }] },
  ]

  it('keeps the latest user turns within limits', () => {
    const history = [1, 2, 3].flatMap(turn)
    expect(trimHistory(history, 2).map((m) => (m.parts[0] as { text: string }).text)).toEqual(['问题2', '想', '问题3', '想'])
    expect(trimHistory(history, 20, 30)).toHaveLength(2)
  })

  it('wraps history and the current request like the source, without reasoning', () => {
    const prompt = buildPromptWithHistory(turn(1), '新问题')
    expect(prompt).toBe(['<conversation_history>', '[USER]\n问题1\n\n[ASSISTANT]\n回答1', '</conversation_history>', '<current_user_request>', '新问题', '</current_user_request>'].join('\n'))
    expect(buildPromptWithHistory([], '只有这句')).toBe('只有这句')
  })
})
