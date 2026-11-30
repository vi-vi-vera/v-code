import { gzipSync } from 'node:zlib'
import { eq, sql } from 'drizzle-orm'
import request from 'supertest'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { recoverStaleRuns } from '../src/agent/recovery.js'
import { createApp } from '../src/app.js'
import { createDb } from '../src/db/client.js'
import { conversations, threads, versions } from '../src/db/schema.js'
import type { ExecChunk, ExecOptions, SandboxProvider } from '../src/sandbox/types.js'
import { createSnapshot, restoreSnapshot } from '../src/version/service.js'
import { TEST_DATABASE_URL } from './global-setup.js'
import { chatDeps, FakeSandbox } from './helpers.js'

const { db, pool } = createDb(TEST_DATABASE_URL)
afterAll(() => pool.end())

type ExecCall = { projectId: string; command: string; stdin?: string }

/** 只关心 exec 的输入输出，不启动 Docker */
class SnapshotSandbox implements SandboxProvider {
  calls: ExecCall[] = []
  outputs: string[] = []
  exitCodes: number[] = []

  async ensure(projectId: string) {
    return { id: `c-${projectId}`, projectId, status: 'running' as const }
  }
  async get(projectId: string) {
    return { id: `c-${projectId}`, projectId, status: 'running' as const }
  }
  async remove() {}
  async listFiles() {
    return []
  }
  async readFile() {
    return { content: '', size: 0, truncated: false }
  }
  async writeFile() {}
  async deleteFile() {}
  async inspectAddress() {
    return null
  }
  async *exec(projectId: string, command: string, options?: ExecOptions): AsyncIterable<ExecChunk> {
    this.calls.push({ projectId, command, stdin: options?.stdin })
    const output = this.outputs.shift()
    if (output !== undefined) yield { type: 'stdout', data: output }
    yield { type: 'exit', code: this.exitCodes.shift() ?? 0 }
  }
}

async function seed() {
  const app = createApp(chatDeps(db, new FakeSandbox()))
  const project = (await request(app).post('/api/projects').send({ name: 'demo' })).body.data.project as { projectId: string }
  const [thread] = await db.insert(threads).values({ projectId: project.projectId }).returning()
  const [conversation] = await db.insert(conversations).values({ threadId: thread!.id, model: 'test', status: 'completed' }).returning()
  return { app, projectId: project.projectId, threadId: thread!.id, conversationId: conversation!.id }
}

const gzipBase64 = () => gzipSync(Buffer.from('fake tar content')).toString('base64')

beforeEach(async () => {
  await db.execute(sql`truncate users, projects, threads, conversations, messages, claude_session_entries, versions cascade`)
})

describe('文件存档', () => {
  it('一轮结束后写入 ready 存档，命令照源码过滤大目录', async () => {
    const { projectId, conversationId } = await seed()
    const sandbox = new SnapshotSandbox()
    const archive = gzipBase64()
    sandbox.outputs = [archive, '3\n']

    await createSnapshot(db, sandbox, { conversationId, projectId, durationMs: 4200 })

    const [row] = await db.select().from(versions).where(eq(versions.conversationId, conversationId))
    expect(row!.status).toBe('ready')
    expect(row!.durationMs).toBe(4200)
    expect(row!.filesCount).toBe(3)
    expect(row!.archive).toBe(archive)
    expect(sandbox.calls[0]!.command).toContain('node_modules')
    expect(sandbox.calls[0]!.command).toContain('-size -10M')
    expect(sandbox.calls[0]!.command).toContain('base64 -w0')
  })

  it('打包失败只记 failed，不影响对话', async () => {
    const { projectId, conversationId } = await seed()
    const sandbox = new SnapshotSandbox()
    sandbox.exitCodes = [1]
    sandbox.outputs = ['', '']

    await createSnapshot(db, sandbox, { conversationId, projectId, durationMs: 1000 })

    const [row] = await db.select().from(versions).where(eq(versions.conversationId, conversationId))
    expect(row!.status).toBe('failed')
    expect(row!.failureReason).toContain('退出码')
    expect(row!.archive).toBe('')
  })

  it('恢复先解压到临时目录再覆盖写，不清空工作目录', async () => {
    const { app, projectId, conversationId } = await seed()
    const sandbox = new SnapshotSandbox()
    const archive = gzipBase64()
    sandbox.outputs = [archive, '2\n']
    await createSnapshot(db, sandbox, { conversationId, projectId, durationMs: 1000 })
    const [row] = await db.select().from(versions).where(eq(versions.conversationId, conversationId))

    const result = await restoreSnapshot(db, sandbox, { projectId, versionId: row!.id })
    const call = sandbox.calls.at(-1)!
    expect(result.restoredFiles).toBe(2)
    expect(call.stdin).toBe(archive)
    expect(call.command).toContain('tar -xzf - -C /tmp/vcode-restore-')
    expect(call.command).toContain('cp -a')
    expect(call.command).not.toContain('rm -rf /workspace')

    // 会话接口把存档信息一起返回给前端
    const session = (await request(app).get(`/api/sessions/${projectId}`).query({ threadId: (await db.select().from(threads)).at(0)!.id })).body.data
    expect(session.conversations[0].checkpoint).toMatchObject({ versionId: row!.id, filesCount: 2, status: 'ready' })
  })

  it('存档不存在或不可用时拒绝恢复', async () => {
    const { projectId } = await seed()
    const sandbox = new SnapshotSandbox()
    await expect(restoreSnapshot(db, sandbox, { projectId, versionId: '00000000-0000-4000-8000-000000000000' })).rejects.toThrow('存档不存在')
  })
})

describe('服务重启遗留轮次', () => {
  it('把 running 标成失败，并停掉沙箱里残留的 runner', async () => {
    const { projectId, threadId } = await seed()
    const [running] = await db.insert(conversations).values({ threadId, model: 'test', status: 'running' }).returning()
    const sandbox = new SnapshotSandbox()

    const count = await recoverStaleRuns(db, sandbox)

    expect(count).toBe(1)
    // seed 里已完成的那一轮不该被动到，只有遗留的 running 被标失败
    const [stale] = await db.select().from(conversations).where(eq(conversations.id, running!.id))
    expect(stale).toMatchObject({ status: 'failed', error: 'interrupted: server restarted' })
    expect(sandbox.calls.some((c) => c.projectId === projectId && c.command.includes('pkill'))).toBe(true)
  })
})
