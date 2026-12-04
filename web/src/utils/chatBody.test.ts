import { beforeEach, describe, expect, it } from 'vitest'
import { useToolsStore } from '@/stores/toolsStore'
import { buildChatBody } from './chatBody'

const messages = [{ parts: [{ type: 'text', text: '你好' }, { type: 'step-start' }, { type: 'text', text: '做个页面' }] }]

beforeEach(() => useToolsStore.getState().reset())

describe('聊天请求体', () => {
  it('只取最后一条消息的文字，未勾选时不带工具字段', () => {
    expect(buildChatBody('p1', messages)).toEqual({ body: { sessionId: 'p1', prompt: '你好\n做个页面' } })
    expect(buildChatBody('p1;t1', messages).body).toMatchObject({ sessionId: 'p1', threadId: 't1', prompt: '你好\n做个页面' })
  })

  it('勾选后带上两个 id 数组，字段名与源码一致', () => {
    useToolsStore.getState().select('mcp', 'm1', 'vcode-demo')
    useToolsStore.getState().select('skill', 's1', 'vcode-static-page')
    expect(buildChatBody('p1', messages).body).toMatchObject({
      selectedMcpInstallationIds: ['m1'],
      selectedSkillIds: ['s1'],
    })
  })

  it('取消勾选后数组消失', () => {
    useToolsStore.getState().select('mcp', 'm1', 'vcode-demo')
    useToolsStore.getState().toggle('mcp', 'm1', 'vcode-demo')
    expect(buildChatBody('p1', messages).body).not.toHaveProperty('selectedMcpInstallationIds')
  })
})
