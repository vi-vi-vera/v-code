import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { ResizeHandle } from './ResizeHandle'

describe('宽度分隔条', () => {
  it('按住拖动时按水平位移回调，松开后不再回调', () => {
    const onDrag = vi.fn()
    render(<ResizeHandle onDrag={onDrag} label="调节宽度" />)
    const handle = screen.getByRole('separator', { name: '调节宽度' })

    fireEvent.mouseDown(handle, { clientX: 100 })
    fireEvent.mouseMove(window, { clientX: 130 })
    fireEvent.mouseMove(window, { clientX: 110 })
    expect(onDrag.mock.calls.map((call) => call[0])).toEqual([30, -20])

    fireEvent.mouseUp(window)
    fireEvent.mouseMove(window, { clientX: 200 })
    expect(onDrag).toHaveBeenCalledTimes(2)
  })
})
