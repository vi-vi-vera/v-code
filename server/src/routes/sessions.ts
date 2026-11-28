import { eq } from 'drizzle-orm'
import { Router } from 'express'
import { latestThreadsFirst, listThreadConversations, type ChatService } from '../agent/chat.js'
import type { Db } from '../db/client.js'
import { projects, threads } from '../db/schema.js'
import { sendSuccess } from '../http.js'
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
    const conversations = currentThread ? await listThreadConversations(db, currentThread.id) : []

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

  router.delete('/:sessionId', async (req, res) => {
    const project = await findOwnProject(db, req.userId, req.params.sessionId)
    // 先删沙箱再删数据：沙箱删失败时数据还在，可以重试
    await sandbox.remove(project.id)
    await db.delete(projects).where(eq(projects.id, project.id))
    sendSuccess(res, undefined, { message: 'Session deleted successfully' })
  })

  return router
}
