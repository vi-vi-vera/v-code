import { eq, sql } from 'drizzle-orm'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { createDb } from '../src/db/client.js'
import { conversations, messages, projects, threads, users } from '../src/db/schema.js'
import { TEST_DATABASE_URL } from './global-setup.js'

const { db, pool } = createDb(TEST_DATABASE_URL)

afterAll(() => pool.end())

beforeEach(async () => {
  await db.execute(sql`truncate users, projects, threads, conversations, messages, claude_session_entries cascade`)
})

async function seed() {
  const [user] = await db.insert(users).values({ name: 'alice' }).returning()
  const [project] = await db.insert(projects).values({ ownerId: user!.id, name: 'demo' }).returning()
  const [thread] = await db.insert(threads).values({ projectId: project!.id }).returning()
  const [conversation] = await db
    .insert(conversations)
    .values({ threadId: thread!.id, model: 'claude-sonnet' })
    .returning()
  return { user: user!, project: project!, thread: thread!, conversation: conversation! }
}

describe('schema', () => {
  it('fills defaults for ids, timestamps and status', async () => {
    const { project, thread, conversation } = await seed()
    expect(project.id).toMatch(/^[0-9a-f-]{36}$/)
    expect(project.createdAt).toBeInstanceOf(Date)
    expect(thread.title).toBe('新对话')
    expect(thread.runtime).toBe('claude')
    expect(conversation.status).toBe('running')
    expect(conversation.finishedAt).toBeNull()
  })

  it('stores message parts as json and keeps them in seq order', async () => {
    const { conversation } = await seed()
    await db.insert(messages).values([
      { conversationId: conversation.id, role: 'assistant', seq: 2, parts: [{ type: 'text', text: '好的' }] },
      { conversationId: conversation.id, role: 'user', seq: 1, parts: [{ type: 'text', text: '你好' }] },
    ])

    const rows = await db.query.messages.findMany({
      where: eq(messages.conversationId, conversation.id),
      orderBy: messages.seq,
    })
    expect(rows.map((r) => r.role)).toEqual(['user', 'assistant'])
    expect(rows[0]!.parts).toEqual([{ type: 'text', text: '你好' }])
  })

  it('rejects duplicate seq within one conversation', async () => {
    const { conversation } = await seed()
    const row = { conversationId: conversation.id, role: 'user' as const, seq: 1, parts: [] }
    await db.insert(messages).values(row)
    await expect(db.insert(messages).values(row)).rejects.toThrow()
  })

  it('rejects a project whose owner does not exist', async () => {
    await expect(
      db.insert(projects).values({ ownerId: '00000000-0000-0000-0000-000000000000', name: 'x' }),
    ).rejects.toThrow()
  })

  it('deleting a project cascades to threads, conversations and messages', async () => {
    const { project, conversation } = await seed()
    await db.insert(messages).values({ conversationId: conversation.id, role: 'user', seq: 1, parts: [] })

    await db.delete(projects).where(eq(projects.id, project.id))

    expect(await db.select().from(threads)).toHaveLength(0)
    expect(await db.select().from(conversations)).toHaveLength(0)
    expect(await db.select().from(messages)).toHaveLength(0)
    expect(await db.select().from(users)).toHaveLength(1)
  })
})
