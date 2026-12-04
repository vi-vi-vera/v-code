import { and, desc, eq, gte, isNotNull } from 'drizzle-orm'
import type { Db } from '../db/client.js'
import { conversations, projects, threads } from '../db/schema.js'

/** 第 14 步：用量统计。直接复用 conversations 现有字段，不新建事件表。 */

export const RECENT_LIMIT = 20
const DAY_MS = 86_400_000

export type UsageRow = {
  conversationId: string
  projectId: string
  projectName: string
  status: string
  model: string
  inputTokens: number | null
  outputTokens: number | null
  cacheReadTokens: number | null
  createdAt: Date
  finishedAt: Date | null
}

export type UsageTotals = {
  turns: number
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  durationMs: number
}

export type UsageByProject = UsageTotals & { projectId: string; projectName: string }

export type UsageRecentTurn = {
  conversationId: string
  projectId: string
  projectName: string
  status: string
  model: string
  createdAt: Date
  durationMs: number
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
}

export type UsageSummary = {
  totals: UsageTotals
  byProject: UsageByProject[]
  recent: UsageRecentTurn[]
}

/** 只有正常结束的轮次计入耗时：失败 / 取消 / 运行中不把等待时间算进去 */
export function durationOf(row: { status: string; createdAt: Date; finishedAt: Date | null }) {
  if (row.status !== 'completed' || !row.finishedAt) return 0
  return Math.max(0, row.finishedAt.getTime() - row.createdAt.getTime())
}

const emptyTotals = (): UsageTotals => ({ turns: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, durationMs: 0 })

/** 纯聚合函数：rows 需按 createdAt 倒序（查询已排序），便于单测直接喂假数据 */
export function summarizeUsage(rows: UsageRow[]): UsageSummary {
  const totals = emptyTotals()
  const groups = new Map<string, UsageByProject>()
  for (const row of rows) {
    const inputTokens = row.inputTokens ?? 0
    const outputTokens = row.outputTokens ?? 0
    const cacheReadTokens = row.cacheReadTokens ?? 0
    const durationMs = durationOf(row)

    totals.turns += 1
    totals.inputTokens += inputTokens
    totals.outputTokens += outputTokens
    totals.cacheReadTokens += cacheReadTokens
    totals.durationMs += durationMs

    let group = groups.get(row.projectId)
    if (!group) {
      group = { projectId: row.projectId, projectName: row.projectName, ...emptyTotals() }
      groups.set(row.projectId, group)
    }
    group.turns += 1
    group.inputTokens += inputTokens
    group.outputTokens += outputTokens
    group.cacheReadTokens += cacheReadTokens
    group.durationMs += durationMs
  }

  return {
    totals,
    byProject: [...groups.values()].sort((a, b) => b.turns - a.turns || a.projectName.localeCompare(b.projectName)),
    recent: rows.slice(0, RECENT_LIMIT).map((row) => ({
      conversationId: row.conversationId,
      projectId: row.projectId,
      projectName: row.projectName,
      status: row.status,
      model: row.model,
      createdAt: row.createdAt,
      durationMs: durationOf(row),
      inputTokens: row.inputTokens ?? 0,
      outputTokens: row.outputTokens ?? 0,
      cacheReadTokens: row.cacheReadTokens ?? 0,
    })),
  }
}

/** 只查当前用户名下有结束时间的轮次；days 省略表示全部历史 */
export async function fetchUsageRows(db: Db, userId: string, days?: number): Promise<UsageRow[]> {
  const conditions = [eq(projects.ownerId, userId), isNotNull(conversations.finishedAt)]
  if (days !== undefined) conditions.push(gte(conversations.createdAt, new Date(Date.now() - days * DAY_MS)))
  return db
    .select({
      conversationId: conversations.id,
      projectId: projects.id,
      projectName: projects.name,
      status: conversations.status,
      model: conversations.model,
      inputTokens: conversations.inputTokens,
      outputTokens: conversations.outputTokens,
      cacheReadTokens: conversations.cacheReadTokens,
      createdAt: conversations.createdAt,
      finishedAt: conversations.finishedAt,
    })
    .from(conversations)
    .innerJoin(threads, eq(conversations.threadId, threads.id))
    .innerJoin(projects, eq(threads.projectId, projects.id))
    .where(and(...conditions))
    .orderBy(desc(conversations.createdAt))
}
