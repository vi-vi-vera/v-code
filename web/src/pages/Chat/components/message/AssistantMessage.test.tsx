import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import type { ChatMessage } from '@/services/api/types'
import { AssistantMessage } from './AssistantMessage'

type Part = ChatMessage['parts'][number]
const part = (value: Record<string, unknown>) => value as unknown as Part

function message(parts: Part[]): ChatMessage {
  return { id: 'a1', role: 'assistant', parts } as ChatMessage
}

const bash = part({
  type: 'tool-Bash',
  toolCallId: 't1',
  state: 'output-available',
  input: { command: 'pnpm test', description: '跑测试' },
  output: '15 passed',
})
const write = part({
  type: 'tool-Write',
  toolCallId: 't2',
  state: 'output-available',
  input: { file_path: '/workspace/src/a.ts', content: 'const a = 1\n' },
  output: 'created',
})
const read = part({ type: 'tool-Read', toolCallId: 't3', state: 'output-available', input: { file_path: '/workspace/src/a.ts' } })
const grep = part({ type: 'tool-Grep', toolCallId: 't4', state: 'output-available', input: { pattern: 'formatDuration' } })
const todo = part({
  type: 'tool-TodoWrite',
  toolCallId: 't5',
  state: 'output-available',
  input: { todos: [{ status: 'completed', content: '读代码' }, { status: 'in_progress', content: '写卡片' }] },
})
const other = part({ type: 'tool-Unknown', toolCallId: 't6', state: 'output-error', input: {}, output: 'boom' })

describe('AssistantMessage', () => {
  it('renders each part type through its own card and shows the turn duration', () => {
    render(
      <AssistantMessage
        message={message([
          part({ type: 'reasoning', text: '先想一下', state: 'done' }),
          part({ type: 'text', text: '我来改这个文件' }),
          bash,
          write,
          read,
          grep,
          todo,
          other,
        ])}
        durationMs={65000}
      />,
    )

    expect(screen.getByText('已思考')).toBeInTheDocument()
    expect(screen.getByText('我来改这个文件')).toBeInTheDocument()
    expect(screen.getByText(/跑测试/)).toBeInTheDocument()
    expect(screen.getByText('a.ts')).toBeInTheDocument()
    expect(screen.getByText(/已浏览/)).toBeInTheDocument()
    expect(screen.getByText('读代码')).toBeInTheDocument()
    expect(screen.getByText('写卡片')).toBeInTheDocument()
    expect(screen.getByText('调用工具 Unknown')).toBeInTheDocument()
    expect(screen.getByLabelText('失败')).toBeInTheDocument()
    expect(screen.getByLabelText('本轮耗时')).toHaveTextContent('1m5s')
  })

  it('opens bash output and file diff on click', () => {
    render(<AssistantMessage message={message([bash, write])} />)
    fireEvent.click(screen.getByText(/跑测试/))
    expect(screen.getByText('15 passed')).toBeInTheDocument()
    expect(screen.getByText('pnpm test')).toBeInTheDocument()

    fireEvent.click(screen.getByText('a.ts'))
    expect(screen.getByText('const a = 1')).toBeInTheDocument()
    expect(screen.getByText('+1')).toBeInTheDocument()
  })

  it('hides the duration while the turn is still running', () => {
    render(<AssistantMessage message={message([part({ type: 'text', text: '还在写' })])} />)
    expect(screen.queryByLabelText('本轮耗时')).not.toBeInTheDocument()
  })

  it('有存档时耗时由卡片显示，消息末尾不重复', () => {
    render(
      <AssistantMessage
        message={message([part({ type: 'text', text: '完成' })])}
        durationMs={65000}
        checkpoint={{ versionId: 'v1', durationMs: 65000, filesCount: 2, totalSize: 1024, status: 'ready', failureReason: null }}
        sessionId="s1"
      />,
    )
    expect(screen.getByText('存档')).toBeInTheDocument()
    expect(screen.getAllByLabelText('本轮耗时')).toHaveLength(1)
  })

  it('取消和中断的轮次显示状态提示', () => {
    const { rerender } = render(<AssistantMessage message={message([part({ type: 'text', text: '写到一半' })])} status="cancelled" />)
    expect(screen.getByText('已取消')).toBeInTheDocument()
    rerender(<AssistantMessage message={message([part({ type: 'text', text: '写到一半' })])} status="failed" />)
    expect(screen.getByText('已中断')).toBeInTheDocument()
  })
})
