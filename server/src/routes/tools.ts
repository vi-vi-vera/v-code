import { Router } from 'express'
import { z } from 'zod'
import type { Db } from '../db/client.js'
import { HttpError, parseBody, sendSuccess } from '../http.js'
import { ALLOWED_BINARIES } from '../preview/manifest.js'
import { customMcpBody, MCP_CATALOG, SKILL_CATALOG } from '../tools/catalog.js'
import {
  installCatalogMcp,
  installCatalogSkill,
  installCustomMcp,
  listInstallations,
  uninstallMcp,
  uninstallSkill,
} from '../tools/service.js'

/**
 * 用户级 MCP / Skill 安装接口，路径与源码一致，挂在 /api/agent 下：
 *   GET    /mcps/catalog                    内置连接器目录
 *   GET    /mcps/installed                 当前用户已安装
 *   POST   /mcps/install                   { catalogId }
 *   POST   /mcps/install-custom            { name, command, args?, env? }
 *   DELETE /mcps/install/:installationId  软删
 *   GET    /skills/catalog / GET /skills/installed / POST /skills/install / DELETE /skills/install/:id
 */
export function createToolsRouter(db: Db) {
  const router = Router()
  const catalogId = z.object({ catalogId: z.string().min(1) })
  const skillId = z.object({ skillId: z.string().min(1) })
  const installationId = z.string().uuid()

  router.get('/mcps/catalog', (_req, res) => {
    sendSuccess(res, { mcps: MCP_CATALOG })
  })

  router.get('/skills/catalog', (_req, res) => {
    sendSuccess(res, {
      skills: SKILL_CATALOG.map(({ content: _content, ...item }) => item),
    })
  })

  router.get('/mcps/installed', async (req, res) => {
    const { mcps } = await listInstallations(db, req.userId)
    sendSuccess(res, { mcps })
  })

  router.get('/skills/installed', async (req, res) => {
    const { skills } = await listInstallations(db, req.userId)
    sendSuccess(res, { skills })
  })

  router.post('/mcps/install', async (req, res) => {
    const body = parseBody(catalogId, req.body)
    sendSuccess(res, { mcp: await installCatalogMcp(db, req.userId, body.catalogId) }, { message: '安装成功' })
  })

  router.post('/mcps/install-custom', async (req, res) => {
    const body = parseBody(customMcpBody, req.body)
    if (!ALLOWED_BINARIES.has(body.command)) throw new HttpError(400, `不允许的命令：${body.command}`)
    if (body.args.some((arg) => /[\r\n\u0000]/.test(arg))) throw new HttpError(400, '参数不能包含换行或空字节')
    sendSuccess(res, { mcp: await installCustomMcp(db, req.userId, body) }, { message: '安装成功' })
  })

  router.post('/skills/install', async (req, res) => {
    const body = parseBody(skillId, req.body)
    sendSuccess(res, { skill: await installCatalogSkill(db, req.userId, body.skillId) }, { message: '安装成功' })
  })

  router.delete('/mcps/install/:installationId', async (req, res) => {
    const id = parseBody(installationId, req.params.installationId)
    sendSuccess(res, await uninstallMcp(db, req.userId, id))
  })

  router.delete('/skills/install/:installationId', async (req, res) => {
    const id = parseBody(installationId, req.params.installationId)
    sendSuccess(res, await uninstallSkill(db, req.userId, id))
  })

  return router
}
