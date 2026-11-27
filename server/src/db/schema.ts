import { sql } from 'drizzle-orm'
import { integer, jsonb, pgEnum, pgTable, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core'

const id = () => uuid('id').primaryKey().defaultRandom()
const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
const updatedAt = () =>
  timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => sql`now()`)

export const users = pgTable('users', {
  id: id(),
  name: text('name').notNull(),
  avatarUrl: text('avatar_url'),
  githubId: text('github_id').unique(),
  createdAt: createdAt(),
})

export const projects = pgTable('projects', {
  id: id(),
  ownerId: uuid('owner_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
})

export const threads = pgTable('threads', {
  id: id(),
  projectId: uuid('project_id')
    .notNull()
    .references(() => projects.id, { onDelete: 'cascade' }),
  title: text('title').notNull().default('新对话'),
  runtime: text('runtime').notNull().default('claude'),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
})

export const conversationStatus = pgEnum('conversation_status', [
  'running',
  'completed',
  'failed',
  'cancelled',
])

export const conversations = pgTable('conversations', {
  id: id(),
  threadId: uuid('thread_id')
    .notNull()
    .references(() => threads.id, { onDelete: 'cascade' }),
  status: conversationStatus('status').notNull().default('running'),
  model: text('model').notNull(),
  createdAt: createdAt(),
  finishedAt: timestamp('finished_at', { withTimezone: true }),
})

export const messageRole = pgEnum('message_role', ['user', 'assistant'])

export const messages = pgTable(
  'messages',
  {
    id: id(),
    conversationId: uuid('conversation_id')
      .notNull()
      .references(() => conversations.id, { onDelete: 'cascade' }),
    role: messageRole('role').notNull(),
    parts: jsonb('parts').notNull(),
    seq: integer('seq').notNull(),
    createdAt: createdAt(),
  },
  (t) => [unique('messages_conversation_seq_unique').on(t.conversationId, t.seq)],
)
