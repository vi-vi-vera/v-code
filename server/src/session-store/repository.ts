import { and, asc, eq, isNotNull, isNull, max, sql } from 'drizzle-orm'
import type { Db } from '../db/client.js'
import { claudeSessionEntries } from '../db/schema.js'

/**
 * claude_session_entries 的读写。逻辑与源码 ClaudeSessionEntryRepository 一致。
 *
 * scope（项目 + 线程）来自签名 token，由后端决定；key 由 SDK 决定。
 * 所有查询都同时带上 scope，runner 无法读写别的线程的记录。
 */

export type SessionStoreScope = { projectId: string; threadId: string }
export type SessionKey = { projectKey: string; sessionId: string; subpath?: string | null }
export type SessionStoreEntry = Record<string, unknown>

const t = claudeSessionEntries

function scopeWhere(scope: SessionStoreScope) {
  return and(eq(t.projectId, scope.projectId), eq(t.threadId, scope.threadId))
}

function subpathWhere(subpath: string | null | undefined) {
  return subpath == null ? isNull(t.claudeSubpath) : eq(t.claudeSubpath, subpath)
}

function entryUuid(entry: SessionStoreEntry): string | null {
  return typeof entry.uuid === 'string' && entry.uuid.trim() ? entry.uuid : null
}

export function createSessionStoreRepository(db: Db) {
  return {
    /** 追加记录。带 uuid 的记录重复追加会被忽略（SDK 失败重试时不会写两份）。 */
    async append(scope: SessionStoreScope, key: SessionKey, entries: SessionStoreEntry[]) {
      if (entries.length === 0) return
      await db
        .insert(t)
        .values(
          entries.map((entry) => ({
            projectId: scope.projectId,
            threadId: scope.threadId,
            claudeProjectKey: key.projectKey,
            claudeSessionId: key.sessionId,
            claudeSubpath: key.subpath ?? null,
            claudeSubpathKey: key.subpath ?? '',
            entryUuid: entryUuid(entry),
            entry,
          })),
        )
        .onConflictDoNothing({
          target: [t.projectId, t.threadId, t.claudeProjectKey, t.claudeSessionId, t.claudeSubpathKey, t.entryUuid],
          where: sql`${t.entryUuid} is not null`,
        })
    },

    /** 按写入顺序读回一个会话的全部记录；没有记录返回 null（SDK 约定）。 */
    async load(scope: SessionStoreScope, key: SessionKey): Promise<SessionStoreEntry[] | null> {
      const rows = await db
        .select({ entry: t.entry })
        .from(t)
        .where(
          and(
            scopeWhere(scope),
            eq(t.claudeProjectKey, key.projectKey),
            eq(t.claudeSessionId, key.sessionId),
            subpathWhere(key.subpath),
          ),
        )
        .orderBy(asc(t.id))
      return rows.length > 0 ? rows.map((r) => r.entry as SessionStoreEntry) : null
    },

    /** 这个线程有没有主会话记录：决定下一轮能不能 resume/continue。 */
    async hasMainTranscript(scope: SessionStoreScope): Promise<boolean> {
      const rows = await db
        .select({ id: t.id })
        .from(t)
        .where(and(scopeWhere(scope), isNull(t.claudeSubpath)))
        .limit(1)
      return rows.length > 0
    },

    async listSessions(scope: SessionStoreScope, projectKey: string) {
      const rows = await db
        .select({ sessionId: t.claudeSessionId, mtime: max(t.createdAt) })
        .from(t)
        .where(and(scopeWhere(scope), eq(t.claudeProjectKey, projectKey), isNull(t.claudeSubpath)))
        .groupBy(t.claudeSessionId)
        .orderBy(sql`max(${t.createdAt}) desc`)
      return rows.map((r) => ({ sessionId: r.sessionId, mtime: r.mtime ? r.mtime.getTime() : 0 }))
    },

    async listSubkeys(scope: SessionStoreScope, key: Pick<SessionKey, 'projectKey' | 'sessionId'>) {
      const rows = await db
        .selectDistinct({ subpath: t.claudeSubpath })
        .from(t)
        .where(
          and(
            scopeWhere(scope),
            eq(t.claudeProjectKey, key.projectKey),
            eq(t.claudeSessionId, key.sessionId),
            isNotNull(t.claudeSubpath),
          ),
        )
        .orderBy(asc(t.claudeSubpath))
      return rows.map((r) => r.subpath!)
    },

    /** 不带 subpath 时删除整个会话（含子记录），带 subpath 时只删该子记录。 */
    async delete(scope: SessionStoreScope, key: SessionKey) {
      const base = and(scopeWhere(scope), eq(t.claudeProjectKey, key.projectKey), eq(t.claudeSessionId, key.sessionId))
      await db.delete(t).where(key.subpath == null ? base : and(base, eq(t.claudeSubpath, key.subpath)))
    },
  }
}

export type SessionStoreRepository = ReturnType<typeof createSessionStoreRepository>
