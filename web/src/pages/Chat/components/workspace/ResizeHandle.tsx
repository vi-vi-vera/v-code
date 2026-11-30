import { type MouseEvent as ReactMouseEvent } from 'react'
import { cn } from '@/lib/utils'

/**
 * 两块面板之间的拖拽分隔条。按下后在 window 上跟踪鼠标移动（拖出分隔条也不会丢），
 * 松开自动解绑；父组件按水平位移更新自己的宽度。
 */
export function ResizeHandle({
  onDrag,
  label,
  className,
}: {
  onDrag: (deltaX: number) => void
  label: string
  className?: string
}) {
  const onMouseDown = (event: ReactMouseEvent<HTMLDivElement>) => {
    event.preventDefault()
    let lastX = event.clientX
    const onMove = (moveEvent: MouseEvent) => {
      const delta = moveEvent.clientX - lastX
      lastX = moveEvent.clientX
      if (delta !== 0) onDrag(delta)
    }
    const onUp = () => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
      document.body.style.cursor = ''
      document.body.style.userSelect = ''
    }
    document.body.style.cursor = 'col-resize'
    document.body.style.userSelect = 'none'
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
  }

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      title={label}
      className={cn(
        'relative w-px shrink-0 cursor-col-resize bg-border/80 transition-colors hover:bg-ring/60 active:bg-ring',
        className,
      )}
      onMouseDown={onMouseDown}
    >
      {/* 视觉线只有 1px，用透明层把可拖拽范围向两侧各扩 4px，细但不难点中 */}
      <span className="absolute inset-y-0 -left-1 -right-1" />
    </div>
  )
}
