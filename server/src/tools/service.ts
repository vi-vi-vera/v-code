import { and, desc, eq, inArray } from 'drizzle-orm'
import type { z } from 'zod'
import type { AgentRunInput } from '../agent-event.js'
import type { Db } from '../db/client.js'
import { mcpInstallations, skillInstallations } from '../db/schema.js'
import { HttpError } from '../http.js'
import { customMcpBody, findMcpCatalog, findSkillCatalog } from './catalog.js'

/** 本轮勾选解析后的结果，直接展开进 AgentRunInput */
export type ResolvedTools = Pick<AgentRunInput, 'mcpServers' | 'skills'>

const INSTALLED = 'installed'
const UNINSTALLED = 'uninstalled'

function publicMcp(row: typeof mcpInstallations.$inferSelect) {
  return {
    installationId: row.id,
    catalogId: row.catalogId,
    name: row.name,
    command: row.command,
    args: row.args,
    env: row.env,
    createdAt: row.createdAt,
  }
}

function publicSkill(row: typeof skillInstallations.$inferSelect) {
  return {
    installationId: row.id,
    skillId: row.skillId,
    name: row.name,
    createdAt: row.createdAt,
  }
}

export async function listInstallations(db: Db, userId: string) {
  const [mcps, skills] = await Promise.all([
    db
      .select()
      .from(mcpInstallations)
      .where(and(eq(mcpInstallations.userId, userId), eq(mcpInstallations.status, INSTALLED)))
      .orderBy(desc(mcpInstallations.createdAt)),
    db
      .select()
      .from(skillInstallations)
      .where(and(eq(skillInstallations.userId, userId), eq(skillInstallations.status, INSTALLED)))
      .orderBy(desc(skillInstallations.createdAt)),
  ])
  return { mcps: mcps.map(publicMcp), skills: skills.map(publicSkill) }
}

export async function installCatalogMcp(db: Db, userId: string, catalogId: string) {
  const item = findMcpCatalog(catalogId)
  if (!item) throw new HttpError(404, '内置连接器不存在')
  const [row] = await db
    .insert(mcpInstallations)
    .values({ userId, catalogId: item.catalogId, name: item.name, command: item.command, args: item.args, env: {} })
    .onConflictDoUpdate({
      target: [mcpInstallations.userId, mcpInstallations.name],
      set: { catalogId: item.catalogId, command: item.command, args: item.args, env: {}, status: INSTALLED, updatedAt: new Date() },
    })
    .returning()
  return publicMcp(row!)
}

export async function installCustomMcp(db: Db, userId: string, body: z.infer<typeof customMcpBody>) {
  const [row] = await db
    .insert(mcpInstallations)
    .values({ userId, catalogId: null, name: body.name, command: body.command, args: body.args, env: body.env })
    .onConflictDoUpdate({
      target: [mcpInstallations.userId, mcpInstallations.name],
      set: { catalogId: null, command: body.command, args: body.args, env: body.env, status: INSTALLED, updatedAt: new Date() },
    })
    .returning()
  return publicMcp(row!)
}

export async function installCatalogSkill(db: Db, userId: string, skillId: string) {
  const item = findSkillCatalog(skillId)
  if (!item) throw new HttpError(404, '内置技能不存在')
  const [row] = await db
    .insert(skillInstallations)
    .values({ userId, skillId: item.skillId, name: item.name, content: item.content })
    .onConflictDoUpdate({
      target: [skillInstallations.userId, skillInstallations.skillId],
      set: { name: item.name, content: item.content, status: INSTALLED, updatedAt: new Date() },
    })
    .returning()
  return publicSkill(row!)
}

export async function uninstallMcp(db: Db, userId: string, installationId: string) {
  const [row] = await db
    .update(mcpInstallations)
    .set({ status: UNINSTALLED, updatedAt: new Date() })
    .where(and(eq(mcpInstallations.id, installationId), eq(mcpInstallations.userId, userId)))
    .returning({ id: mcpInstallations.id })
  if (!row) throw new HttpError(404, '安装记录不存在')
  return { uninstalled: true }
}

export async function uninstallSkill(db: Db, userId: string, installationId: string) {
  const [row] = await db
    .update(skillInstallations)
    .set({ status: UNINSTALLED, updatedAt: new Date() })
    .where(and(eq(skillInstallations.id, installationId), eq(skillInstallations.userId, userId)))
    .returning({ id: skillInstallations.id })
  if (!row) throw new HttpError(404, '安装记录不存在')
  return { uninstalled: true }
}

/**
 * 把本轮请求里的两个 id 数组翻译成 runner 需要的配置。
 * 与源码一致：只认当前用户、且状态为已安装的记录，任何一个失效都整轮拒绝。
 */
export async function resolveSelectedTools(
  db: Db,
  userId: string,
  mcpIds: string[] = [],
  skillIds: string[] = [],
): Promise<ResolvedTools> {
  const uniqueMcpIds = [...new Set(mcpIds)]
  const uniqueSkillIds = [...new Set(skillIds)]
  const [mcps, skills] = await Promise.all([
    uniqueMcpIds.length
      ? db
          .select()
          .from(mcpInstallations)
          .where(and(eq(mcpInstallations.userId, userId), eq(mcpInstallations.status, INSTALLED), inArray(mcpInstallations.id, uniqueMcpIds)))
      : Promise.resolve([]),
    uniqueSkillIds.length
      ? db
          .select()
          .from(skillInstallations)
          .where(and(eq(skillInstallations.userId, userId), eq(skillInstallations.status, INSTALLED), inArray(skillInstallations.id, uniqueSkillIds)))
      : Promise.resolve([]),
  ])
  if (mcps.length !== uniqueMcpIds.length) throw new HttpError(400, '有连接器未安装或已移除，请刷新后重试')
  if (skills.length !== uniqueSkillIds.length) throw new HttpError(400, '有技能未安装或已移除，请刷新后重试')

  return {
    ...(mcps.length
      ? {
          mcpServers: Object.fromEntries(
            mcps.map((row) => [row.name, { command: row.command, args: row.args, env: row.env }]),
          ),
        }
      : {}),
    ...(skills.length ? { skills: skills.map((row) => ({ name: row.name, content: row.content })) } : {}),
  }
}
