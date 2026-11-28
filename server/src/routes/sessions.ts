import { and, eq, inArray } from 'drizzle-orm'
import { Router } from 'express'
import { latestThreadsFirst, listThreadConversations, type ChatService } from '../agent/chat.js'
import type { Db } from '../db/client.js'
import { conversations as conversationsTable, projects, threads, versions } from '../db/schema.js'
import { HttpError, sendSuccess } from '../http.js'
import { restoreSnapshot } from '../version/service.js'
import type { SandboxProvider } from '../sandbox/types.js'
import { buildInitialPromptState } from './initial-prompt-state.js'
import { findOwnProject, formatProject, formatThread } from './projects.js'

/**
 * 会话接口，路径与源码一致（sessionId 就是 projectId）：
 *   GET    /api/sessions/:sessionId?threadId=   项目详情 + 首条 prompt 与是否自动发送 + 线程列表 + 当前线程的对话和消息 + 流状态
 *   DELETE /api/sessions/:sessionId             删除项目（连同沙箱）
 *
 * threadId 不传时取最近活跃的线程；传 new 时返回空草稿（源码约定）。
 */
export function createSessionsRouter(db: Db, sandbox: SandboxProvider, chat: ChatService) {
  const router = Router()

  router.get('/:sessionId', async (req, res) => {
    const project = await findOwnProject(db, req.userId, req.params.sessionId)
    const chatThreads = await db.query.threads.findMany({
      where: eq(threads.projectId, project.id),
      orderBy: latestThreadsFirst,
    })
    const requested = typeof req.query.threadId === 'string' ? req.query.threadId : undefined
    const isDraft = requested === 'new'
    const currentThread = isDraft ? null : (chatThreads.find((t) => t.id === requested) ?? (requested ? null : chatThreads[0] ?? null))
    const conversationRows = currentThread ? await listThreadConversations(db, currentThread.id) : []
    const versionRows =
      conversationRows.length > 0
        ? await db.select().from(versions).where(inArray(versions.conversationId, conversationRows.map((c) => c.id)))
        : []
    const checkpoints = new Map(
      versionRows.map((v) => [
        v.conversationId,
        {
          versionId: v.id,
          durationMs: v.durationMs,
          filesCount: v.filesCount,
          totalSize: v.totalSize,
          status: v.status,
          failureReason: v.failureReason,
        },
      ]),
    )
    const conversations = conversationRows.map((c) => ({ ...c, checkpoint: checkpoints.get(c.id) ?? null }))

    const active = chat.activeConversationIn(conversations.map((c) => c.id))
    sendSuccess(res, {
      ...formatProject(project),
      prompt: project.prompt,
      initialPromptState: buildInitialPromptState({
        prompt: project.prompt,
        explicitThread: !!requested && !isDraft,
        hasCurrentThread: !!currentThread,
        chatThreadCount: chatThreads.length,
        conversationCount: conversations.length,
      }),
      activeThreadId: currentThread?.id ?? null,
      currentThread: currentThread ? formatThread(currentThread) : null,
      chatThreads: chatThreads.map(formatThread),
      conversations,
      streamStatus: active ? { hasActiveStream: true, conversationId: active, threadId: currentThread!.id } : { hasActiveStream: false },
    })
  })

  /** POST /api/sessions/:sessionId/versions/:versionId/restore：把某一轮的文件存档写回沙箱 */
  router.post('/:sessionId/versions/:versionId/restore', async (req, res) => {
    const project = await findOwnProject(db, req.userId, req.params.sessionId)
    const running = await db
      .select({ id: conversationsTable.id })
      .from(conversationsTable)
      .innerJoin(threads, eq(conversationsTable.threadId, threads.id))
      .where(and(eq(threads.projectId, project.id), eq(conversationsTable.status, 'running')))
    // 恢复会覆盖文件，只拒绝「本进程里真的在跑」的轮次（服务重启遗留的 running 不算）
    if (chat.activeConversationIn(running.map((r) => r.id))) {
      throw new HttpError(423, '项目里有一轮对话正在运行，请等它结束或先停止后再恢复')
    }
    try {
      sendSuccess(res, await restoreSnapshot(db, sandbox, { projectId: project.id, versionId: req.params.versionId }))
    } catch (err) {
      throw new HttpError(400, err instanceof Error ? err.message : String(err))
    }
  })

  router.delete('/:sessionId', async (req, res) => {
    const project = await findOwnProject(db, req.userId, req.params.sessionId)
    // 先删沙箱再删数据：沙箱删失败时数据还在，可以重试
    await sandbox.remove(project.id)
    await db.delete(projects).where(eq(projects.id, project.id))
    sendSuccess(res, undefined, { message: 'Session deleted successfully' })
  })

  return router
}
