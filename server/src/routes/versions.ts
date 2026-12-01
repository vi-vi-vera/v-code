import { and, desc, eq, inArray } from 'drizzle-orm'
import { Router } from 'express'
import { z } from 'zod'
import type { Db } from '../db/client.js'
import { messages, versionFileChanges, versions } from '../db/schema.js'
import { HttpError, sendSuccess } from '../http.js'
import { compareArchives, type ChangeType, type DiffStats } from '../version/diff.js'
import { findOwnProject } from './projects.js'

/**
 * 版本只读接口，路径与源码一致：
 *   GET /api/sessions/:sessionId/versions                 版本列表（跨线程，按时间倒序）
 *   GET /api/sessions/:sessionId/versions/diff?to=&from=  差异（默认与 parent 比，可带 filePath 取单文件正文）
 *
 * 恢复仍用第 8 步的 POST /api/sessions/:sessionId/versions/:versionId/restore。
 */

type DiffFile = {
  filePath: string
  changeType: ChangeType
  linesAdded: number
  linesDeleted: number
  isBinary: boolean
  tooLarge: boolean
  oldContent: string | null
  newContent: string | null
}

/** 版本列表的标题用这一轮用户说的第一句话，取不到就留空 */
function firstText(parts: unknown): string {
  if (!Array.isArray(parts)) return ''
  const text = parts.find((part) => part && typeof part === 'object' && part.type === 'text' && typeof part.text === 'string')
  return typeof text?.text === 'string' ? text.text.slice(0, 100) : ''
}

function statsOf(files: DiffFile[]): DiffStats {
  return {
    filesChanged: files.length,
    insertions: files.reduce((sum, file) => sum + file.linesAdded, 0),
    deletions: files.reduce((sum, file) => sum + file.linesDeleted, 0),
  }
}

export function createVersionsRouter(db: Db) {
  const router = Router()

  router.get('/:sessionId/versions', async (req, res) => {
    const project = await findOwnProject(db, req.userId, req.params.sessionId)
    const rows = await db
      .select({
        versionId: versions.id,
        conversationId: versions.conversationId,
        parentVersionId: versions.parentVersionId,
        status: versions.status,
        filesCount: versions.filesCount,
        totalSize: versions.totalSize,
        durationMs: versions.durationMs,
        diffReady: versions.diffReady,
        failureReason: versions.failureReason,
        createdAt: versions.createdAt,
      })
      .from(versions)
      .where(eq(versions.projectId, project.id))
      .orderBy(desc(versions.createdAt))

    const ids = rows.map((row) => row.conversationId)
    const firstMessages =
      ids.length > 0
        ? await db
            .select({ conversationId: messages.conversationId, parts: messages.parts })
            .from(messages)
            .where(and(inArray(messages.conversationId, ids), eq(messages.role, 'user'), eq(messages.seq, 1)))
        : []
    const titles = new Map(firstMessages.map((row) => [row.conversationId, firstText(row.parts)]))

    sendSuccess(res, { versions: rows.map((row) => ({ ...row, title: titles.get(row.conversationId) ?? '' })) })
  })

  // /versions/diff 必须排在 /:versionId 之类的路由之前
  router.get('/:sessionId/versions/diff', async (req, res) => {
    const project = await findOwnProject(db, req.userId, req.params.sessionId)
    const query = z
      .object({ to: z.uuid(), from: z.uuid().optional(), filePath: z.string().min(1).max(500).optional() })
      .safeParse(req.query)
    if (!query.success) throw new HttpError(400, z.prettifyError(query.error))
    const { to, from, filePath } = query.data

    const [target] = await db.select().from(versions).where(and(eq(versions.id, to), eq(versions.projectId, project.id)))
    if (!target) throw new HttpError(404, '版本不存在')
    if (target.status !== 'ready' || !target.archive) throw new HttpError(400, '这轮没有可用的存档')

    const fromId = from ?? target.parentVersionId ?? null
    const [parent] = fromId
      ? await db.select().from(versions).where(and(eq(versions.id, fromId), eq(versions.projectId, project.id)))
      : []
    if (fromId && !parent) throw new HttpError(404, '对比的版本不存在')
    if (parent && (parent.status !== 'ready' || !parent.archive)) throw new HttpError(400, '对比的版本没有可用存档')

    // 相邻且已算好就纯读表；任意两个版本对比则实时解两份存档（与源码的非相邻路径一致）
    const adjacent = fromId === target.parentVersionId
    const cached = adjacent && target.diffReady
    let allFiles: DiffFile[]
    if (cached) {
      const rows = await db
        .select()
        .from(versionFileChanges)
        .where(eq(versionFileChanges.versionId, target.id))
        .orderBy(versionFileChanges.path)
      allFiles = rows.map((row) => ({
        filePath: row.path,
        changeType: row.changeType,
        linesAdded: row.linesAdded,
        linesDeleted: row.linesDeleted,
        isBinary: row.isBinary,
        tooLarge: row.tooLarge,
        oldContent: row.oldContent,
        newContent: row.newContent,
      }))
    } else {
      const { changes } = compareArchives(parent?.archive ?? null, target.archive)
      allFiles = changes.map((change) => ({
        filePath: change.path,
        changeType: change.changeType,
        linesAdded: change.linesAdded,
        linesDeleted: change.linesDeleted,
        isBinary: change.isBinary,
        tooLarge: change.tooLarge,
        oldContent: change.oldContent,
        newContent: change.newContent,
      }))
    }

    const stats = statsOf(allFiles)
    // index 模式只给文件清单，点开某个文件才返回正文（避免一次拉回整包内容）
    const files = (filePath ? allFiles.filter((file) => file.filePath === filePath) : allFiles).map((file) => ({
      ...file,
      oldContent: filePath ? file.oldContent : null,
      newContent: filePath ? file.newContent : null,
    }))
    sendSuccess(res, { source: cached ? 'database' : 'archive', mode: filePath ? 'file' : 'index', fromVersionId: fromId, files, stats })
  })

  return router
}
