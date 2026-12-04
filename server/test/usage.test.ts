import { sql } from 'drizzle-orm'
import request from 'supertest'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { createDb } from '../src/db/client.js'
import { conversations, projects, threads, users } from '../src/db/schema.js'
import { durationOf, RECENT_LIMIT, summarizeUsage, type UsageRow } from '../src/usage/service.js'
import { TEST_DATABASE_URL } from './global-setup.js'
import { chatDeps, FakeSandbox } from './helpers.js'

const { db, pool } = createDb(TEST_DATABASE_URL)
afterAll(() => pool.end())

const now = new Date('2026-12-04T10:00:00.000Z')
const DAY_MS = 86_400_000

function row(overrides: Partial<UsageRow> = {}): UsageRow {
  return {
    conversationId: 'c1',
    projectId: 'p1',
    projectName: 'demo',
    status: 'completed',
    model: 'test',
    inputTokens: 100,
    outputTokens: 20,
    cacheReadTokens: 5,
    createdAt: new Date(now.getTime() - 10_000),
    finishedAt: now,
    ...overrides,
  }
}

describe('用量聚合（纯函数）', () => {
  it('按项目分组汇总轮次、三类 token 与耗时', () => {
    const result = summarizeUsage([
      row(),
      row({ conversationId: 'c2', inputTokens: 200, outputTokens: 30, cacheReadTokens: 0 }),
      row({ conversationId: 'c3', projectId: 'p2', projectName: 'another', inputTokens: 50, outputTokens: 5, cacheReadTokens: 1 }),
    ])
    expect(result.totals).toEqual({ turns: 3, inputTokens: 350, outputTokens: 55, cacheReadTokens: 6, durationMs: 30_000 })
    expect(result.byProject).toHaveLength(2)
    expect(result.byProject[0]).toMatchObject({ projectId: 'p1', turns: 2, inputTokens: 300, durationMs: 20_000 })
    expect(result.byProject[1]).toMatchObject({ projectId: 'p2', turns: 1 })
    expect(result.recent).toHaveLength(3)
  })

  it('NULL token 当作 0；失败与取消计入轮次但不计入耗时', () => {
    const result = summarizeUsage([
      row({ status: 'failed', inputTokens: null, outputTokens: null, cacheReadTokens: null }),
      row({ status: 'cancelled', conversationId: 'c2', inputTokens: 10 }),
    ])
    expect(result.totals).toEqual({ turns: 2, inputTokens: 10, outputTokens: 20, cacheReadTokens: 5, durationMs: 0 })
    expect(result.recent[0]).toMatchObject({ status: 'failed', inputTokens: 0, durationMs: 0 })
    expect(durationOf({ status: 'running', createdAt: now, finishedAt: now })).toBe(0)
    expect(durationOf({ status: 'completed', createdAt: now, finishedAt: new Date(now.getTime() - 1) })).toBe(0)
  })

  it('空数据返回全 0，最近明细最多 20 条且保持倒序', () => {
    expect(summarizeUsage([])).toEqual({
      totals: { turns: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, durationMs: 0 },
      byProject: [],
      recent: [],
    })
    const rows = Array.from({ length: RECENT_LIMIT + 5 }, (_, index) =>
      row({ conversationId: `c${index}`, createdAt: new Date(now.getTime() - index * 1000) }),
    )
    const result = summarizeUsage(rows)
    expect(result.totals.turns).toBe(RECENT_LIMIT + 5)
    expect(result.recent).toHaveLength(RECENT_LIMIT)
    expect(result.recent[0]!.conversationId).toBe('c0')
    expect(result.recent.at(-1)!.conversationId).toBe(`c${RECENT_LIMIT - 1}`)
  })
})

let app: ReturnType<typeof createApp>

beforeEach(async () => {
  await db.execute(sql`truncate users, projects, threads, conversations, messages, claude_session_entries cascade`)
  app = createApp(chatDeps(db, new FakeSandbox()))
})

type TurnOptions = {
  name?: string
  status?: 'completed' | 'failed' | 'cancelled' | 'running'
  inputTokens?: number | null
  outputTokens?: number | null
  cacheReadTokens?: number | null
  createdAt?: Date
  finishedAt?: Date | null
}

async function seedTurn(options: TurnOptions = {}) {
  const project = (await request(app).post('/api/projects').send({ name: options.name ?? 'demo' })).body.data.project as {
    projectId: string
  }
  const [thread] = await db.insert(threads).values({ projectId: project.projectId }).returning()
  const [conversation] = await db
    .insert(conversations)
    .values({
      threadId: thread!.id,
      model: 'test',
      status: options.status ?? 'completed',
      inputTokens: options.inputTokens === undefined ? 100 : options.inputTokens,
      outputTokens: options.outputTokens === undefined ? 20 : options.outputTokens,
      cacheReadTokens: options.cacheReadTokens === undefined ? 5 : options.cacheReadTokens,
      createdAt: options.createdAt ?? now,
      finishedAt: options.finishedAt === undefined ? now : options.finishedAt,
    })
    .returning()
  return { projectId: project.projectId, conversationId: conversation!.id }
}

async function seedOtherUserTurn() {
  const [other] = await db.insert(users).values({ name: 'other' }).returning()
  const [project] = await db.insert(projects).values({ ownerId: other!.id, name: 'other-proj' }).returning()
  const [thread] = await db.insert(threads).values({ projectId: project!.id }).returning()
  await db.insert(conversations).values({
    threadId: thread!.id, model: 'test', status: 'completed',
    inputTokens: 999, outputTokens: 999, cacheReadTokens: 999, finishedAt: now,
  })
}

describe('GET /api/usage/summary', () => {
  it('空库返回全 0 和空列表', async () => {
    const res = await request(app).get('/api/usage/summary')
    expect(res.status).toBe(200)
    expect(res.body.data).toEqual({
      totals: { turns: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, durationMs: 0 },
      byProject: [],
      recent: [],
    })
  })

  it('只统计当前用户的项目，且只含有结束时间的轮次', async () => {
    await seedTurn({ name: 'a' })
    await seedTurn({ name: 'b', inputTokens: 200 })
    await seedOtherUserTurn()
    await seedTurn({ name: 'running', finishedAt: null, status: 'running' })

    const res = await request(app).get('/api/usage/summary')
    expect(res.body.data.totals).toEqual({ turns: 2, inputTokens: 300, outputTokens: 40, cacheReadTokens: 10, durationMs: 0 })
    expect(res.body.data.byProject).toHaveLength(2)
    expect(res.body.data.recent).toHaveLength(2)
  })

  it('days 过滤最近 N 天，非法参数返回 400', async () => {
    await seedTurn()
    await seedTurn({ name: 'old', inputTokens: 7, createdAt: new Date(Date.now() - 40 * DAY_MS) })

    const all = await request(app).get('/api/usage/summary')
    expect(all.body.data.totals.turns).toBe(2)
    const recent = await request(app).get('/api/usage/summary').query({ days: 30 })
    expect(recent.body.data.totals.turns).toBe(1)
    expect(recent.body.data.totals.inputTokens).toBe(100)
    expect((await request(app).get('/api/usage/summary').query({ days: 0 })).status).toBe(400)
  })
})
