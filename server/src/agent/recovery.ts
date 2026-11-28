import { eq, inArray } from 'drizzle-orm'
import type { Db } from '../db/client.js'
import { conversations, threads } from '../db/schema.js'
import type { SandboxProvider } from '../sandbox/types.js'

/**
 * 服务启动时的遗留清理（对应源码 conversation-running-recovery.service.ts）。
 *
 * 单进程部署：刚启动时内存里没有任何活跃流，所以数据库里状态仍是 running 的轮次
 * 一定是上一次进程留下的。把它们标成失败，并且——v-code 特有的——停掉常驻沙箱里
 * 残留的 runner 进程，否则它会继续跑完、继续消耗模型额度。
 */
export async function recoverStaleRuns(db: Db, sandbox: SandboxProvider): Promise<number> {
  const stale = await db
    .select({ id: conversations.id, projectId: threads.projectId })
    .from(conversations)
    .innerJoin(threads, eq(conversations.threadId, threads.id))
    .where(eq(conversations.status, 'running'))
  if (stale.length === 0) return 0

  await db
    .update(conversations)
    .set({ status: 'failed', error: 'interrupted: server restarted', finishedAt: new Date() })
    .where(inArray(conversations.id, stale.map((r) => r.id)))

  for (const projectId of new Set(stale.map((r) => r.projectId))) {
    try {
      // [r]unner.mjs 的写法避免 pkill 匹配到自己所在的命令行
      for await (const chunk of sandbox.exec(projectId, "pkill -TERM -f '[r]unner.mjs' || true")) void chunk
    } catch {
      // 沙箱容器已经不存在，无需处理
    }
  }
  return stale.length
}
