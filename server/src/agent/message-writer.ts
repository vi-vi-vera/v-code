import { eq } from 'drizzle-orm'
import type { Db } from '../db/client.js'
import { messages } from '../db/schema.js'
import type { PartDelta } from './ui-stream.js'

/**
 * 把新的 part 片段合并进已有的 parts（规则与源码 MessageRepository.update 的 mergeParts 一致）：
 * - 工具结果（isResult）：找到同一 toolCallId、带 input 的调用 part，更新它的 state 和 output
 * - 文字：找到最后一个同 id 的文字 part，把文字接在后面
 * - 思考：从后往前找，遇到文字或工具就停；找到思考 part 就接在后面
 * - 其他：追加到末尾
 *
 * 纯函数，不改动入参。
 */
export function mergeParts(existing: unknown[], incoming: PartDelta[]): unknown[] {
  const parts = existing.map((p) => ({ ...(p as Record<string, unknown>) }))

  for (const part of incoming) {
    if ('isResult' in part && part.isResult) {
      const index = parts.findIndex((p) => p.toolCallId === part.toolCallId && p.input !== undefined)
      if (index !== -1) {
        parts[index] = { ...parts[index], state: part.state, output: part.output }
      } else {
        parts.push({ ...part })
      }
      continue
    }

    if (part.type === 'text') {
      const index = findLastIndex(parts, (p) => p.type === 'text' && p.id === part.id)
      if (index !== -1) parts[index] = { ...parts[index], text: String(parts[index]!.text) + part.text }
      else parts.push({ ...part })
      continue
    }

    if (part.type === 'reasoning') {
      let index = -1
      for (let i = parts.length - 1; i >= 0; i--) {
        const p = parts[i]!
        if (p.type === 'reasoning') {
          index = i
          break
        }
        if (p.type === 'text' || (typeof p.type === 'string' && p.type.startsWith('tool-'))) break
      }
      if (index !== -1) parts[index] = { ...parts[index], text: String(parts[index]!.text) + part.text }
      else parts.push({ ...part })
      continue
    }

    parts.push({ ...part })
  }

  return parts
}

function findLastIndex<T>(items: T[], predicate: (item: T) => boolean) {
  for (let i = items.length - 1; i >= 0; i--) if (predicate(items[i]!)) return i
  return -1
}

/**
 * 助手消息的增量写入器（对应源码 createSandboxAssistantMessageStore）。
 *
 * 一轮开始时先插入一条空的 assistant 消息；运行中收到的 part 片段先攒在内存里，
 * 停顿 200ms 后批量“读出 → 合并 → 写回”。写入串行执行，保证顺序。
 * 这样后端中途崩溃时，已经输出的内容也已在数据库里。
 */
export function createAssistantMessageWriter(db: Db, messageId: string, flushDelayMs = 200) {
  let pending: PartDelta[] = []
  let timer: ReturnType<typeof setTimeout> | null = null
  let chain: Promise<void> = Promise.resolve()

  const doFlush = () => {
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
    if (pending.length === 0) return
    const batch = pending
    pending = []
    chain = chain
      .catch(() => undefined)
      .then(async () => {
        const [row] = await db.select({ parts: messages.parts }).from(messages).where(eq(messages.id, messageId))
        if (!row) return
        await db
          .update(messages)
          .set({ parts: mergeParts(row.parts as unknown[], batch) })
          .where(eq(messages.id, messageId))
      })
      .catch((err: unknown) => console.error('[message-writer] failed to persist parts', err))
  }

  return {
    enqueue(parts: PartDelta[]) {
      if (parts.length === 0) return
      pending.push(...parts)
      if (timer) clearTimeout(timer)
      timer = setTimeout(doFlush, flushDelayMs)
    },
    /** 立刻写入还没落库的片段，并等待所有写入完成 */
    async flush() {
      doFlush()
      await chain
    },
  }
}
