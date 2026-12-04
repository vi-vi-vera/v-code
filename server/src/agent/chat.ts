import { randomUUID } from 'node:crypto'
import { and, desc, eq, inArray, sql } from 'drizzle-orm'
import type { AgentEvent, AgentRunInput } from '../agent-event.js'
import type { Db } from '../db/client.js'
import { conversations, messages, projects, threads } from '../db/schema.js'
import type { SandboxProvider } from '../sandbox/types.js'
import type { SessionStoreRepository } from '../session-store/repository.js'
import type { SessionStoreTokens } from '../session-store/token.js'
import type { AuthService } from '../auth/service.js'
import type { ResolvedTools } from '../tools/service.js'
import { createSnapshot } from '../version/service.js'
import {
  buildPromptWithHistory,
  isResumeInitializationFailure,
  loadThreadHistory,
  resolveContext,
  type ContextDecision,
} from './context.js'
import { createAssistantMessageWriter } from './message-writer.js'
import { runAgent, type ModelGatewayEnv } from './run-agent.js'
import { UIMessageTranslator, type UIChunk } from './ui-stream.js'

export const SESSION_STORE_PATH = '/api/agent/sandbox/claude-session-store'

export type SnapshotParams = { conversationId: string; projectId: string; durationMs: number }

export type ChatDeps = {
  db: Db
  sandbox: SandboxProvider
  /** 有值时启用 GitHub 登录与会话鉴权；缺省（测试）仍用本地占位用户 */
  auth?: AuthService
  gateway: ModelGatewayEnv
  model: string
  sessionStore: SessionStoreRepository
  tokens: SessionStoreTokens
  /** 沙箱里访问后端用的地址，例如 http://host.docker.internal:4000 */
  sandboxCallbackBaseUrl: string
  /** 一轮正常结束后拍文件存档；测试里替换成空实现，避免额外的沙箱命令干扰断言 */
  captureSnapshot?: (params: SnapshotParams) => Promise<void>
}

/** 项目里已有一轮在运行（对应源码 423 session_locked） */
export class ProjectBusyError extends Error {
  constructor(readonly conversationId: string) {
    super('Session is locked: a conversation is already running')
  }
}

export class NotFoundError extends Error {}

/** 草稿线程的占位 id：前端点“新对话”后发送时带上它，后端新建线程（与源码 DRAFT_THREAD_ID 一致） */
export const DRAFT_THREAD_ID = 'new'

export type StartChatParams = {
  userId: string
  projectId: string
  /** 不传：用最近的线程，没有就新建；'new'：新建；其他：指定线程 */
  threadId?: string
  prompt: string
  model?: string
  traceId: string
  /** 本轮勾选的 MCP / Skill，由路由校验后传入 */
  tools?: ResolvedTools
}

export type StartedChat = {
  conversationId: string
  /** 逐个产出要发给前端的 UI 消息块；无论成功失败都会以 finish 结束，并在结束前完成落库 */
  chunks: AsyncIterable<UIChunk>
}

export function createChatService(deps: ChatDeps) {
  const { db } = deps
  const captureSnapshot = deps.captureSnapshot ?? ((params: SnapshotParams) => createSnapshot(db, deps.sandbox, params))
  /** 本进程里正在运行的对话，用于取消，以及识别服务重启后遗留的 running 记录 */
  const activeRuns = new Map<string, AbortController>()

  /**
   * 发送一条消息并启动一轮 AI 对话。
   *
   * 1. 锁住项目行，检查项目里有没有正在运行的对话（一个项目一个沙箱，同一时间只跑一轮）
   * 2. 新建 conversation，插入用户消息和一条空的助手消息——即使后面失败，用户说过的话也不会丢
   * 3. 后台运行：决定续接方式 → 在沙箱里运行 runner → 边推送边增量写库
   */
  async function start(params: StartChatParams, signal?: AbortSignal): Promise<StartedChat> {
    const model = params.model ?? deps.model
    const assistantMessageId = randomUUID()

    const prepared = await db.transaction(async (tx) => {
      const [project] = await tx
        .select({ id: projects.id })
        .from(projects)
        .where(and(eq(projects.id, params.projectId), eq(projects.ownerId, params.userId)))
        .for('update')
      if (!project) throw new NotFoundError('session not found')

      // 项目级并发检查。running 但不在本进程里的记录，是服务重启前留下的，标记为失败后放行
      const running = await tx
        .select({ id: conversations.id })
        .from(conversations)
        .innerJoin(threads, eq(conversations.threadId, threads.id))
        .where(and(eq(threads.projectId, params.projectId), eq(conversations.status, 'running')))
      const stale = running.filter((r) => !activeRuns.has(r.id)).map((r) => r.id)
      if (stale.length > 0) {
        await tx
          .update(conversations)
          .set({ status: 'failed', error: 'interrupted: server restarted', finishedAt: new Date() })
          .where(inArray(conversations.id, stale))
      }
      const live = running.find((r) => activeRuns.has(r.id))
      if (live) throw new ProjectBusyError(live.id)

      // 并发检查通过后才解析线程，避免 423 时白白建出空线程
      const thread = await resolveThread(tx, params)
      const previous = await tx.query.conversations.findFirst({ where: eq(conversations.threadId, thread.id) })
      const [conversation] = await tx
        .insert(conversations)
        .values({ threadId: thread.id, userId: params.userId, model, agentSessionId: thread.providerThreadId })
        .returning({ id: conversations.id })
      const conversationId = conversation!.id
      const metadata = { conversationId, model }
      await tx.insert(messages).values([
        { conversationId, role: 'user', seq: 1, parts: [{ type: 'text', text: params.prompt }], traceId: params.traceId, metadata },
        { id: assistantMessageId, conversationId, role: 'assistant', seq: 2, parts: [], traceId: params.traceId, metadata },
      ])
      const now = new Date()
      await tx.update(threads).set({ currentConversationId: conversationId, lastMessageAt: now }).where(eq(threads.id, thread.id))
      await tx.update(projects).set({ updatedAt: now }).where(eq(projects.id, params.projectId))
      return { conversationId, thread, hasPreviousConversation: !!previous }
    })

    const controller = new AbortController()
    activeRuns.set(prepared.conversationId, controller)
    signal?.addEventListener('abort', () => controller.abort(), { once: true })

    return {
      conversationId: prepared.conversationId,
      chunks: run({ ...params, model, ...prepared, assistantMessageId, signal: controller.signal }),
    }
  }

  async function* run(ctx: {
    userId: string
    projectId: string
    prompt: string
    model: string
    conversationId: string
    assistantMessageId: string
    thread: typeof threads.$inferSelect
    hasPreviousConversation: boolean
    signal: AbortSignal
    tools?: ResolvedTools
  }): AsyncIterable<UIChunk> {
    const startedAt = Date.now()
    const scope = { projectId: ctx.projectId, threadId: ctx.thread.id }
    // start 块带 conversationId/sessionId，finish 块带 conversationId/threadId（与源码一致）；
    // 草稿线程的前端靠 finish 里的 threadId 把地址栏的 new 换成真实 id
    const translator = new UIMessageTranslator(
      ctx.assistantMessageId,
      { conversationId: ctx.conversationId, sessionId: ctx.projectId },
      { conversationId: ctx.conversationId, threadId: ctx.thread.id },
    )
    const writer = createAssistantMessageWriter(db, ctx.assistantMessageId)
    const push = (event: AgentEvent) => {
      const { chunks, parts } = translator.push(event)
      writer.enqueue(parts)
      return chunks
    }

    yield* translator.begin()
    try {
      await deps.sandbox.ensure(ctx.projectId)

      let decision = resolveContext({
        providerThreadId: ctx.thread.providerThreadId,
        hasMainTranscript: await deps.sessionStore.hasMainTranscript(scope),
        hasPreviousConversation: ctx.hasPreviousConversation,
      })
      if (decision.clearPointer) await clearPointer(ctx.thread.id, ctx.conversationId)

      const token = deps.tokens.create({ ...scope, userId: ctx.userId })
      const sessionStore = { endpoint: `${deps.sandboxCallbackBaseUrl.replace(/\/$/, '')}${SESSION_STORE_PATH}`, token }
      const buildInput = async (d: ContextDecision): Promise<AgentRunInput> => ({
        prompt:
          d.source === 'thread_history'
            ? buildPromptWithHistory(await loadThreadHistory(db, ctx.thread.id, ctx.conversationId), ctx.prompt)
            : ctx.prompt,
        model: ctx.model,
        sessionStore,
        ...(d.resumeSessionId ? { resumeSessionId: d.resumeSessionId } : {}),
        ...(d.continueSession ? { continueSession: true } : {}),
        ...(ctx.tools?.mcpServers ? { mcpServers: ctx.tools.mcpServers } : {}),
        ...(ctx.tools?.skills ? { skills: ctx.tools.skills } : {}),
      })

      // 第一次尝试。resume/continue 时，开头的错误先压住：如果是“会话记录接不上”，降级重试，不让用户看到
      const canFallback = decision.source === 'claude_resume' || decision.source === 'claude_continue'
      const held: AgentEvent[] = []
      for await (const event of runAgent({ sandbox: deps.sandbox, projectId: ctx.projectId, input: await buildInput(decision), gateway: deps.gateway, signal: ctx.signal })) {
        const isFailure = event.type === 'error' || (event.type === 'finish' && event.reason === 'error')
        if (canFallback && isFailure && !translator.result.emittedMeaningfulOutput) {
          held.push(event)
          continue
        }
        yield* push(event)
      }

      if (held.length > 0) {
        const errorText = held.flatMap((e) => (e.type === 'error' ? [e.message] : [])).join('; ')
        if (!ctx.signal.aborted && isResumeInitializationFailure(errorText, translator.result.emittedMeaningfulOutput)) {
          // 对应源码 switchToThreadHistoryFallback：清掉续接指针，把历史消息拼进 prompt 重试一次
          await clearPointer(ctx.thread.id, ctx.conversationId)
          decision = { source: 'thread_history', clearPointer: false }
          for await (const event of runAgent({ sandbox: deps.sandbox, projectId: ctx.projectId, input: await buildInput(decision), gateway: deps.gateway, signal: ctx.signal })) {
            yield* push(event)
          }
        } else {
          for (const event of held) yield* push(event)
        }
      }
    } catch (err) {
      // 沙箱启动失败等 runner 之外的错误，同样以 error + finish 收尾
      yield* push({ type: 'error', message: err instanceof Error ? err.message : String(err) })
      yield* push({ type: 'finish', reason: 'error' })
    } finally {
      await writer.flush()
      await finalize(ctx, translator, startedAt)
      // 快照写完再解除「运行中」，这样前端最后一轮轮询能拿到带存档的会话
      activeRuns.delete(ctx.conversationId)
    }
  }

  async function clearPointer(threadId: string, conversationId: string) {
    await db.update(threads).set({ providerThreadId: null }).where(eq(threads.id, threadId))
    await db.update(conversations).set({ agentSessionId: null }).where(eq(conversations.id, conversationId))
  }

  async function finalize(
    ctx: { conversationId: string; assistantMessageId: string; projectId: string; thread: typeof threads.$inferSelect; signal: AbortSignal },
    translator: UIMessageTranslator,
    startedAt: number,
  ) {
    const { result } = translator
    const status = ctx.signal.aborted ? 'cancelled' : result.status
    await db.transaction(async (tx) => {
      // 一点内容都没有产出（例如沙箱启动失败）时，不留一条空的助手消息
      const [assistant] = await tx.select({ parts: messages.parts }).from(messages).where(eq(messages.id, ctx.assistantMessageId))
      if (assistant && (assistant.parts as unknown[]).length === 0) {
        await tx.delete(messages).where(eq(messages.id, ctx.assistantMessageId))
      }
      await tx
        .update(conversations)
        .set({
          status,
          error: status === 'completed' ? null : (result.error ?? (status === 'cancelled' ? 'cancelled' : null)),
          agentSessionId: result.sessionId ?? null,
          inputTokens: result.usage?.inputTokens,
          outputTokens: result.usage?.outputTokens,
          cacheReadTokens: result.usage?.cacheReadTokens,
          finishedAt: new Date(),
        })
        .where(and(eq(conversations.id, ctx.conversationId), eq(conversations.status, 'running')))
      // 更新续接指针：下一轮用这次的 sessionId resume（对应源码 chat_threads.provider_thread_id）
      await tx
        .update(threads)
        .set({ lastMessageAt: new Date(), ...(result.sessionId ? { providerThreadId: result.sessionId } : {}) })
        .where(eq(threads.id, ctx.thread.id))
    })

    // 只有正常结束才拍存档；取消 / 失败不建版本（源码会先建 pending 再标 failed，这里简化）
    if (status === 'completed') {
      await captureSnapshot({
        conversationId: ctx.conversationId,
        projectId: ctx.projectId,
        durationMs: Date.now() - startedAt,
      })
    }
  }

  /** 取消一轮对话（对应源码 POST /api/conversations/:id/cancel） */
  async function cancel(userId: string, conversationId: string) {
    const [row] = await db
      .select({ id: conversations.id, status: conversations.status })
      .from(conversations)
      .innerJoin(threads, eq(conversations.threadId, threads.id))
      .innerJoin(projects, eq(threads.projectId, projects.id))
      .where(and(eq(conversations.id, conversationId), eq(projects.ownerId, userId)))
    if (!row) throw new NotFoundError('Conversation not found')
    if (row.status !== 'running') {
      return { cancelled: false, reason: `Conversation is not running (current status: ${row.status})`, status: row.status }
    }
    const controller = activeRuns.get(conversationId)
    if (controller) {
      controller.abort()
    } else {
      // 不在本进程里运行（服务重启前遗留），直接改状态
      await db
        .update(conversations)
        .set({ status: 'cancelled', error: 'cancelled', finishedAt: new Date() })
        .where(and(eq(conversations.id, conversationId), eq(conversations.status, 'running')))
    }
    return { cancelled: true, conversationId, status: 'cancelled' as const }
  }

  function activeConversationIn(conversationIds: string[]) {
    return conversationIds.find((id) => activeRuns.has(id))
  }

  return { start, cancel, activeConversationIn }
}

export type ChatService = ReturnType<typeof createChatService>

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0]

/** 线程排序：最近聊过的在前，从没发过消息的排后面（与源码 listByProjectId 一致；Postgres 的 desc 默认把 null 排最前） */
export const latestThreadsFirst = [sql`${threads.lastMessageAt} desc nulls last`, desc(threads.updatedAt)]

/** 解析这一轮写入哪个线程（对应源码 ChatThreadResolverService.resolveForWrite） */
async function resolveThread(tx: Tx, params: StartChatParams) {
  if (params.threadId && params.threadId !== DRAFT_THREAD_ID) {
    const thread = await tx.query.threads.findFirst({
      where: and(eq(threads.id, params.threadId), eq(threads.projectId, params.projectId)),
    })
    if (!thread) throw new NotFoundError('thread not found')
    return thread
  }
  if (!params.threadId) {
    const latest = await tx.query.threads.findFirst({
      where: eq(threads.projectId, params.projectId),
      orderBy: latestThreadsFirst,
    })
    if (latest) return latest
  }
  // 新线程的标题取首条消息的前 80 个字（与源码 generateThreadTitle 一致）
  const [created] = await tx.insert(threads).values({ projectId: params.projectId, title: params.prompt.trim().slice(0, 80) }).returning()
  return created!
}

/** 线程的对话及消息，按时间顺序（对应源码 GET /api/sessions/:id 里的 conversations） */
export async function listThreadConversations(db: Db, threadId: string) {
  const convs = await db.query.conversations.findMany({
    where: eq(conversations.threadId, threadId),
    orderBy: (c, { asc }) => [asc(c.createdAt)],
  })
  if (convs.length === 0) return []
  const rows = await db
    .select({
      id: messages.id,
      conversationId: messages.conversationId,
      role: messages.role,
      parts: messages.parts,
      metadata: messages.metadata,
      seq: messages.seq,
      createdAt: messages.createdAt,
    })
    .from(messages)
    .where(inArray(messages.conversationId, convs.map((c) => c.id)))
    .orderBy(messages.seq)
  return convs.map((c) => ({
    ...c,
    conversationId: c.id,
    messages: rows.filter((m) => m.conversationId === c.id).map(({ conversationId: _c, seq: _s, ...m }) => ({ ...m, messageId: m.id })),
  }))
}
