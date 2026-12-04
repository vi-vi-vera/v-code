import { randomUUID } from 'node:crypto'
import { Router, type Response } from 'express'
import { z } from 'zod'
import { DRAFT_THREAD_ID, NotFoundError, ProjectBusyError, type ChatService } from '../agent/chat.js'
import type { UIChunk } from '../agent/ui-stream.js'
import type { Db } from '../db/client.js'
import { HttpError, parseBody, sendSuccess } from '../http.js'
import { resolveSelectedTools } from '../tools/service.js'

/** AI SDK UI 消息流约定的响应头（与 ai 包中的 UI_MESSAGE_STREAM_HEADERS 一致） */
const UI_STREAM_HEADERS = {
  'content-type': 'text/event-stream',
  'cache-control': 'no-cache',
  connection: 'keep-alive',
  'x-vercel-ai-ui-message-stream': 'v1',
  // 告诉 nginx 之类的反向代理不要缓冲，否则前端会卡住、一次性收到所有内容
  'x-accel-buffering': 'no',
}

const chatBody = z.object({
  sessionId: z.uuid(),
  /** 不传：用最近的线程（没有就新建）；'new'：新建线程（与源码一致） */
  threadId: z.union([z.literal(DRAFT_THREAD_ID), z.uuid()]).optional(),
  prompt: z.string().trim().min(1).max(100_000),
  model: z.string().min(1).optional(),
  /** 本轮勾选的用户级 MCP / Skill 安装 id（字段名与源码一致） */
  selectedMcpInstallationIds: z.array(z.uuid()).max(20).optional(),
  selectedSkillIds: z.array(z.uuid()).max(20).optional(),
})

/**
 * POST /api/agent/sandbox/chat（路径与请求体字段与源码一致）
 * 以 SSE 返回 AI SDK UI 消息流：每条 data: {JSON}\n\n，最后 data: [DONE]\n\n
 */
export function createAgentRouter(chat: ChatService, db: Db) {
  const router = Router()

  router.post('/sandbox/chat', async (req, res) => {
    const body = parseBody(chatBody, req.body)
    const traceId = randomUUID()
    // 勾选的工具必须属于当前用户且仍处已安装状态；非法 id 在开跑前就挡掉
    const tools = await resolveSelectedTools(db, req.userId, body.selectedMcpInstallationIds, body.selectedSkillIds)

    let started
    try {
      started = await chat.start(
        { userId: req.userId, projectId: body.sessionId, threadId: body.threadId, prompt: body.prompt, model: body.model, traceId, tools },
      )
    } catch (err) {
      if (err instanceof ProjectBusyError) {
        throw new HttpError(423, err.message, { conversationId: err.conversationId, recoverable: true, reason: 'session_locked' })
      }
      if (err instanceof NotFoundError) throw new HttpError(404, err.message)
      throw err
    }

    res.writeHead(200, { ...UI_STREAM_HEADERS, 'x-trace-id': traceId, 'x-conversation-id': started.conversationId })
    res.flushHeaders()

    // 流的消费与 HTTP 连接解耦（对应源码 streamManager）：刷新页面 / 关掉标签页只是少了订阅者，
    // 后台这一轮继续跑完并落库，前端刷新后靠 streamStatus + 轮询把内容补回屏幕。
    // 真正取消只走 POST /api/conversations/:id/cancel（useAgent.stop 会先调它）。
    void (async () => {
      try {
        for await (const chunk of started.chunks) writeSse(res, chunk)
        if (!res.destroyed) res.end('data: [DONE]\n\n')
      } catch (err) {
        console.error('[agent] stream failed', err)
      }
    })()
  })

  return router
}

/** POST /api/conversations/:conversationId/cancel（与源码一致） */
export function createConversationsRouter(chat: ChatService) {
  const router = Router()

  router.post('/:conversationId/cancel', async (req, res) => {
    if (!z.uuid().safeParse(req.params.conversationId).success) throw new HttpError(404, 'Conversation not found')
    try {
      sendSuccess(res, await chat.cancel(req.userId, req.params.conversationId))
    } catch (err) {
      if (err instanceof NotFoundError) throw new HttpError(404, err.message)
      throw err
    }
  })

  return router
}

function writeSse(res: Response, chunk: UIChunk) {
  if (res.destroyed) return
  res.write(`data: ${JSON.stringify(chunk)}\n\n`)
}
