import { randomUUID } from 'node:crypto'
import { eq, sql } from 'drizzle-orm'
import request from 'supertest'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { DEMO_MCP_PATH } from '../src/agent-event.js'
import { createApp } from '../src/app.js'
import { createDb } from '../src/db/client.js'
import { mcpInstallations, users } from '../src/db/schema.js'
import { resolveSelectedTools } from '../src/tools/service.js'
import { TEST_DATABASE_URL } from './global-setup.js'
import { chatDeps, FakeSandbox } from './helpers.js'

const { db, pool } = createDb(TEST_DATABASE_URL)
afterAll(() => pool.end())

let sandbox: FakeSandbox
let app: ReturnType<typeof createApp>

beforeEach(async () => {
  // users 被 cascade truncate 时，两张安装表会一起清空
  await db.execute(sql`truncate users, projects, threads, conversations, messages, claude_session_entries cascade`)
  sandbox = new FakeSandbox()
  app = createApp(chatDeps(db, sandbox))
})

async function createProject() {
  const res = await request(app).post('/api/projects').send({ name: 'demo' })
  return res.body.data.project.projectId as string
}

async function installMcp(catalogId = 'demo') {
  return (await request(app).post('/api/agent/mcps/install').send({ catalogId })).body.data.mcp as {
    installationId: string
    name: string
  }
}

async function installSkill(skillId = 'static-page') {
  return (await request(app).post('/api/agent/skills/install').send({ skillId })).body.data.skill as {
    installationId: string
    name: string
  }
}

describe('用户级 MCP / Skill 安装', () => {
  it('目录接口返回内置项，Skill 目录不把正文发给前端', async () => {
    const mcps = await request(app).get('/api/agent/mcps/catalog')
    const skills = await request(app).get('/api/agent/skills/catalog')
    expect(mcps.body.data.mcps[0]).toMatchObject({ catalogId: 'demo', name: 'vcode-demo', command: 'node', args: [DEMO_MCP_PATH] })
    expect(skills.body.data.skills).toHaveLength(3)
    expect(skills.body.data.skills[0]).not.toHaveProperty('content')
  })

  it('安装、重复安装与软删都只认当前用户', async () => {
    const first = await installMcp()
    const again = await installMcp()
    expect(again.installationId).toBe(first.installationId)

    const custom = await request(app)
      .post('/api/agent/mcps/install-custom')
      .send({ name: 'my-mcp', command: 'npx', args: ['-y', 'some-mcp'], env: { FOO: 'bar' } })
    expect(custom.status).toBe(200)
    const skill = await installSkill('preview-check')

    const installed = await request(app).get('/api/agent/mcps/installed')
    expect(installed.body.data.mcps.map((m: { name: string }) => m.name).sort()).toEqual(['my-mcp', 'vcode-demo'])
    const installedSkills = await request(app).get('/api/agent/skills/installed')
    expect(installedSkills.body.data.skills).toHaveLength(1)
    expect(installedSkills.body.data.skills[0]).not.toHaveProperty('content')

    const removed = await request(app).delete(`/api/agent/mcps/install/${first.installationId}`)
    expect(removed.body.data).toEqual({ uninstalled: true })
    const after = await request(app).get('/api/agent/mcps/installed')
    expect(after.body.data.mcps.map((m: { name: string }) => m.name)).toEqual(['my-mcp'])

    const removedSkill = await request(app).delete(`/api/agent/skills/install/${skill.installationId}`)
    expect(removedSkill.body.data).toEqual({ uninstalled: true })
  })

  it('自定义 MCP 拒绝白名单外的命令与非法名称', async () => {
    const badCommand = await request(app)
      .post('/api/agent/mcps/install-custom')
      .send({ name: 'bad', command: 'bash', args: ['-c', 'rm -rf /'] })
    expect(badCommand.status).toBe(400)
    const badName = await request(app)
      .post('/api/agent/mcps/install-custom')
      .send({ name: '../evil', command: 'node', args: [] })
    expect(badName.status).toBe(400)
    const unknownCatalog = await request(app).post('/api/agent/mcps/install').send({ catalogId: 'nope' })
    expect(unknownCatalog.status).toBe(404)
  })

  it('别人的安装项既看不到也不能被本轮勾选', async () => {
    await installMcp() // 触发本地占位用户创建
    const [local] = await db.select({ id: users.id }).from(users).where(eq(users.name, 'local'))
    const [other] = await db.insert(users).values({ name: 'other' }).returning({ id: users.id })
    const [foreign] = await db
      .insert(mcpInstallations)
      .values({ userId: other!.id, catalogId: 'demo', name: 'vcode-demo', command: 'node', args: [DEMO_MCP_PATH], env: {} })
      .returning({ id: mcpInstallations.id })

    const list = await request(app).get('/api/agent/mcps/installed')
    expect(list.body.data.mcps).toHaveLength(1)
    await expect(resolveSelectedTools(db, local!.id, [foreign!.id])).rejects.toMatchObject({ status: 400 })
  })
})

describe('聊天请求里的本轮勾选', () => {
  it('勾选的安装项会写进 runner 的 stdin；未勾选时不带这两个字段', async () => {
    const sessionId = await createProject()
    const mcp = await installMcp()
    const skill = await installSkill()

    const picked = await request(app)
      .post('/api/agent/sandbox/chat')
      .send({ sessionId, prompt: 'hi', selectedMcpInstallationIds: [mcp.installationId], selectedSkillIds: [skill.installationId] })
    expect(picked.status).toBe(200)
    const input = sandbox.input(0)
    expect(input.mcpServers).toEqual({ 'vcode-demo': { command: 'node', args: [DEMO_MCP_PATH], env: {} } })
    expect(input.skills).toHaveLength(1)
    expect(input.skills[0]).toMatchObject({ name: 'vcode-static-page' })
    expect(input.skills[0].content).toContain('name: vcode-static-page')

    const plain = await request(app).post('/api/agent/sandbox/chat').send({ sessionId, prompt: 'second' })
    expect(plain.status).toBe(200)
    const plainInput = sandbox.input(1)
    expect(plainInput.mcpServers).toBeUndefined()
    expect(plainInput.skills).toBeUndefined()
  })

  it('未安装、已移除或乱填的 id 在开跑前就返回 400', async () => {
    const sessionId = await createProject()
    const unknown = await request(app)
      .post('/api/agent/sandbox/chat')
      .send({ sessionId, prompt: 'hi', selectedMcpInstallationIds: [randomUUID()] })
    expect(unknown.status).toBe(400)
    expect(sandbox.execCalls).toHaveLength(0)

    const mcp = await installMcp()
    await request(app).delete(`/api/agent/mcps/install/${mcp.installationId}`)
    const removed = await request(app)
      .post('/api/agent/sandbox/chat')
      .send({ sessionId, prompt: 'hi', selectedMcpInstallationIds: [mcp.installationId] })
    expect(removed.status).toBe(400)
  })
})
