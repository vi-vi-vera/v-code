import type { CSSProperties } from 'react'
import { cn } from '@/lib/utils'

/**
 * 流光文字（加载提示用）。效果与源码 ai-elements/shimmer.tsx 相同：
 * 一道亮光从右往左扫过文字。源码用 motion 动画库，这里用 CSS 动画实现（keyframes 在 index.css）。
 */
export function Shimmer({ children, className, duration = 2 }: { children: string; className?: string; duration?: number }) {
  return (
    <span
      className={cn('relative inline-block bg-[length:250%_100%,auto] bg-clip-text text-transparent', className)}
      style={
        {
          '--spread': `${children.length * 2}px`,
          backgroundImage:
            'linear-gradient(90deg,#0000 calc(50% - var(--spread)),var(--color-background),#0000 calc(50% + var(--spread))), linear-gradient(var(--color-muted-foreground), var(--color-muted-foreground))',
          backgroundRepeat: 'no-repeat, padding-box',
          animation: `shimmer ${duration}s linear infinite`,
        } as CSSProperties
      }
    >
      {children}
    </span>
  )
}
