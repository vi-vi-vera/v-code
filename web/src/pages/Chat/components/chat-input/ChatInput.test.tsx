import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { ChatInput } from './ChatInput'

function setup(props: Partial<Parameters<typeof ChatInput>[0]> = {}) {
  const onSubmit = vi.fn<(text: string) => boolean | void>()
  render(<ChatInput onSubmit={onSubmit} {...props} />)
  return { onSubmit, input: screen.getByLabelText('输入消息') as HTMLTextAreaElement }
}

describe('ChatInput', () => {
  it('sends on Enter and clears the box', async () => {
    const { onSubmit, input } = setup()
    fireEvent.change(input, { target: { value: '  做个计数器 ' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onSubmit).toHaveBeenCalledWith('做个计数器')
    expect(input.value).toBe('')
  })

  it('does not send on Shift+Enter or while an IME is composing', () => {
    const { onSubmit, input } = setup()
    fireEvent.change(input, { target: { value: 'ni' } })
    fireEvent.keyDown(input, { key: 'Enter', shiftKey: true })
    fireEvent.compositionStart(input)
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it('keeps the text when the submit handler reports failure', async () => {
    const onSubmit = vi.fn(async () => false)
    render(<ChatInput onSubmit={onSubmit} />)
    const input = screen.getByLabelText('输入消息') as HTMLTextAreaElement
    fireEvent.change(input, { target: { value: '建项目' } })
    fireEvent.click(screen.getByLabelText('发送'))
    await vi.waitFor(() => expect(input.value).toBe('建项目'))
  })

  it('shows a stop button instead of send while streaming', () => {
    const onStop = vi.fn()
    const { onSubmit, input } = setup({ isStreaming: true, onStop })
    fireEvent.change(input, { target: { value: 'x' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onSubmit).not.toHaveBeenCalled()
    expect(screen.queryByLabelText('发送')).toBeNull()
    fireEvent.click(screen.getByLabelText('停止'))
    expect(onStop).toHaveBeenCalled()
  })

  it('工具栏有工具选择按钮', () => {
    setup()
    expect(screen.getByRole('button', { name: '选择工具' })).toBeInTheDocument()
  })
})
