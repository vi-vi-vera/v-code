import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { usageAPI } from '@/services/api/usageAPI'
import type { UsageSummary as UsageData } from '@/services/api/types'
import { UsageSummary } from './UsageSummary'

vi.mock('@/services/api/usageAPI', () => ({ usageAPI: { summary: vi.fn() } }))
const summary = vi.mocked(usageAPI.summary)

const data: UsageData = {
  totals: { turns: 3, inputTokens: 300, outputTokens: 50, cacheReadTokens: 20, durationMs: 65_000 },
  byProject: [
    { projectId: 'p1', projectName: 'demo', turns: 2, inputTokens: 200, outputTokens: 30, cacheReadTokens: 10, durationMs: 45_000 },
    { projectId: 'p2', projectName: 'another', turns: 1, inputTokens: 100, outputTokens: 20, cacheReadTokens: 10, durationMs: 20_000 },
  ],
  recent: [
    {
      conversationId: 'c1', projectId: 'p1', projectName: 'demo', status: 'completed', model: 'test',
      createdAt: '2026-12-04T10:00:00.000Z', durationMs: 30_000, inputTokens: 100, outputTokens: 20, cacheReadTokens: 5,
    },
  ],
}
const empty: UsageData = {
  totals: { turns: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, durationMs: 0 },
  byProject: [],
  recent: [],
}

beforeEach(() => {
  vi.clearAllMocks()
  summary.mockResolvedValue(data)
})

describe('用量概览', () => {
  it('显示轮次、Token 总量与总耗时', async () => {
    render(<UsageSummary />)
    expect(await screen.findByText('3')).toBeInTheDocument()
    expect(screen.getByText('370')).toBeInTheDocument()
    expect(screen.getByText('1m5s')).toBeInTheDocument()
  })

  it('明细弹窗按项目分组并显示最近轮次', async () => {
    render(<UsageSummary />)
    await screen.findByText('3')
    fireEvent.click(screen.getByRole('button', { name: '查看明细' }))
    expect(await screen.findByText('按项目')).toBeInTheDocument()
    // 项目名在「按项目」和「最近轮次」两张表里各出现一次
    expect(screen.getAllByText('demo')).toHaveLength(2)
    expect(screen.getByText('another')).toBeInTheDocument()
    expect(screen.getByText('最近轮次')).toBeInTheDocument()
    expect(screen.getByText('completed')).toBeInTheDocument()
  })

  it('空数据显示 0 并在明细里给空态', async () => {
    summary.mockResolvedValue(empty)
    render(<UsageSummary />)
    expect(await screen.findByText('0s')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '查看明细' }))
    expect(await screen.findAllByText('还没有完成的对话')).toHaveLength(2)
  })

  it('接口报错显示错误信息，点重试重新请求', async () => {
    summary.mockRejectedValueOnce(new Error('读取失败')).mockResolvedValue(data)
    render(<UsageSummary />)
    expect(await screen.findByRole('alert')).toHaveTextContent('读取失败')
    fireEvent.click(screen.getByRole('button', { name: '重试' }))
    await waitFor(() => expect(summary).toHaveBeenCalledTimes(2))
    expect(await screen.findByText('370')).toBeInTheDocument()
  })
})
