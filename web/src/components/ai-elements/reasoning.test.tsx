import { act, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { Reasoning } from './reasoning'

describe('Reasoning', () => {
  it('shows thinking while streaming and the elapsed seconds after it ends', async () => {
    const { rerender } = render(<Reasoning text="先看一下项目结构" isStreaming />)
    expect(screen.getByText('思考中…')).toBeInTheDocument()
    expect(screen.getByText('先看一下项目结构')).toBeInTheDocument()

    rerender(<Reasoning text="先看一下项目结构" isStreaming={false} />)
    expect(await screen.findByText(/已思考 \d+ 秒/)).toBeInTheDocument()
  })

  it('shows a generic label for history and auto-closes one second after mount', () => {
    vi.useFakeTimers()
    try {
      render(<Reasoning text="历史里的思考" />)
      expect(screen.getByText('已思考')).toBeInTheDocument()
      expect(screen.getByText('历史里的思考')).toBeInTheDocument()
      act(() => vi.advanceTimersByTime(1100))
      expect(screen.queryByText('历史里的思考')).not.toBeInTheDocument()
    } finally {
      vi.useRealTimers()
    }
  })
})
