import { and, desc, eq, inArray, sql } from 'drizzle-orm'
import { Router } from 'express'
import { z } from 'zod'
import type { ChatService } from '../agent/chat.js'
import type { Db } from '../db/client.js'
import { conversations, projectImportJobs, projects, threads } from '../db/schema.js'
import { HttpError, parseBody, sendSuccess } from '../http.js'

/**
 * 项目接口，路径与源码一致：
 *   GET    /api/projects?limit=&offset=   列表（置顶优先，再按更新时间）
 *   POST   /api/projects                  新建
 *   PATCH  /api/projects/:projectId       改名 / 置顶
 *   POST   /api/projects/:projectId/threads  新建线程
 */

const createProjectBody = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  prompt: z.string().max(100_000).optional(),
})
const updateProjectBody = z
  .object({ name: z.string().trim().min(1).max(100).optional(), pinned: z.boolean().optional() })
  .refine((v) => v.name !== undefined || v.pinned !== undefined, { message: 'At least one field must be provided' })
const createThreadBody = z.object({ title: z.string().trim().min(1).max(200).optional() })

export function formatProject(project: typeof projects.$inferSelect) {
  return {
    projectId: project.id,
    sessionId: project.id,
    name: project.name,
    isPinned: !!project.pinnedAt,
    pinnedAt: project.pinnedAt,
    createdAt: project.createdAt,
    updatedAt: project.updatedAt,
  }
}

/** 查项目并确认属于当前用户；不存在或不属于都按 404 处理，不暴露别人的项目是否存在 */
export async function findOwnProject(db: Db, userId: string, projectId: string) {
  if (!z.uuid().safeParse(projectId).success) throw new HttpError(404, 'Project not found')
  const project = await db.query.projects.findFirst({ where: and(eq(projects.id, projectId), eq(projects.ownerId, userId)) })
  if (!project) throw new HttpError(404, 'Project not found')
  return project
}

/** 项目里有正在运行的对话时，拒绝会改动沙箱文件的操作（人工保存、版本恢复） */
export async function assertProjectIdle(db: Db, chat: ChatService, projectId: string, action = '改动文件') {
  const running = await db
    .select({ id: conversations.id })
    .from(conversations)
    .innerJoin(threads, eq(conversations.threadId, threads.id))
    .where(and(eq(threads.projectId, projectId), eq(conversations.status, 'running')))
  // 只拒绝「本进程里真的在跑」的轮次；服务重启遗留的 running 不算
  if (chat.activeConversationIn(running.map((r) => r.id))) {
    throw new HttpError(423, `项目里有一轮对话正在运行，请等它结束或先停止后再${action}`)
  }
}

function intParam(value: unknown, fallback: number, min: number, max: number) {
  const n = Number.parseInt(String(value ?? ''), 10)
  return Math.min(Math.max(Number.isFinite(n) ? n : fallback, min), max)
}

export function createProjectsRouter(db: Db) {
  const router = Router()

  router.get('/', async (req, res) => {
    const limit = intParam(req.query.limit, 20, 1, 100)
    const offset = intParam(req.query.offset, 0, 0, Number.MAX_SAFE_INTEGER)
    const where = eq(projects.ownerId, req.userId)
    const [rows, [count]] = await Promise.all([
      db
        .select()
        .from(projects)
        .where(where)
        .orderBy(sql`${projects.pinnedAt} desc nulls last`, desc(projects.updatedAt))
        .limit(limit)
        .offset(offset),
      db.select({ total: sql<number>`count(*)::int` }).from(projects).where(where),
    ])
    // 带上该项目最近一条 Git 导入任务的状态，前端据此显示徽标并决定是否轮询
    const projectIds = rows.map((row) => row.id)
    const jobs = projectIds.length
      ? await db.select().from(projectImportJobs).where(inArray(projectImportJobs.projectId, projectIds)).orderBy(desc(projectImportJobs.createdAt))
      : []
    const latest = new Map<string, typeof projectImportJobs.$inferSelect>()
    for (const job of jobs) if (!latest.has(job.projectId)) latest.set(job.projectId, job)

    sendSuccess(res, {
      projects: rows.map((row) => ({
        ...formatProject(row),
        importStatus: latest.get(row.id)?.status ?? null,
        importError: latest.get(row.id)?.error ?? null,
      })),
      count: rows.length,
      total: count?.total ?? 0,
      limit,
      offset,
    })
  })

  router.post('/', async (req, res) => {
    const body = parseBody(createProjectBody, req.body ?? {})
    const name = body.name || body.prompt?.trim().slice(0, 100) || 'Untitled Project'
    const prompt = body.prompt?.trim() || null
    const [project] = await db.insert(projects).values({ ownerId: req.userId, name, prompt }).returning()
    sendSuccess(res, { project: formatProject(project!) }, { status: 201 })
  })

  router.patch('/:projectId', async (req, res) => {
    const project = await findOwnProject(db, req.userId, req.params.projectId)
    const body = parseBody(updateProjectBody, req.body ?? {})
    const [updated] = await db
      .update(projects)
      .set({
        ...(body.name !== undefined ? { name: body.name } : {}),
        ...(body.pinned !== undefined ? { pinnedAt: body.pinned ? new Date() : null } : {}),
      })
      .where(eq(projects.id, project.id))
      .returning()
    sendSuccess(res, formatProject(updated!))
  })

  router.post('/:projectId/threads', async (req, res) => {
    const project = await findOwnProject(db, req.userId, req.params.projectId)
    const { title } = parseBody(createThreadBody, req.body ?? {})
    const [thread] = await db.insert(threads).values({ projectId: project.id, title }).returning()
    sendSuccess(res, { thread: formatThread(thread!), projectId: project.id }, { status: 201 })
  })

  return router
}

export function formatThread(thread: typeof threads.$inferSelect) {
  return { ...thread, threadId: thread.id }
}
