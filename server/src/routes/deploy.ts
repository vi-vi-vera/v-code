import { Router } from 'express'
import type { ChatService } from '../agent/chat.js'
import type { Db } from '../db/client.js'
import {
  getDeploymentStatus,
  listDeployments,
  offlineDeployment,
  startDeploy,
} from '../deploy/service.js'
import { HttpError, sendSuccess } from '../http.js'
import type { SandboxProvider } from '../sandbox/types.js'
import { assertProjectIdle, findOwnProject } from './projects.js'

/**
 * 静态网站发布接口（对应源码 build-preview.routes.ts 的精简版）：
 *   POST /api/deploy/:sessionId                         一键发布，立刻返回 building 记录
 *   GET  /api/deploy/:sessionId                         部署历史 + 当前站点地址
 *   GET  /api/deploy/:sessionId/status/:deploymentId    轮询构建状态
 *   POST /api/deploy/:sessionId/:deploymentId/offline   下线（历史保留）
 *
 * 走 /api，因此自动带会话鉴权；站点本身由 /deploy/:hash/* 提供，不要求登录。
 */
export function createDeployRouter(db: Db, sandbox: SandboxProvider, chat: ChatService) {
  const router = Router()

  router.post('/:sessionId', async (req, res) => {
    const project = await findOwnProject(db, req.userId, req.params.sessionId)
    await assertProjectIdle(db, chat, project.id, '发布')
    try {
      sendSuccess(res, await startDeploy(db, sandbox, project.id), { status: 202 })
    } catch (err) {
      // 读不到构建计划是用户输入问题，不是服务端错误
      throw new HttpError(400, err instanceof Error ? err.message : String(err))
    }
  })

  router.get('/:sessionId/status/:deploymentId', async (req, res) => {
    const project = await findOwnProject(db, req.userId, req.params.sessionId)
    const row = await getDeploymentStatus(db, project.id, req.params.deploymentId)
    if (!row) throw new HttpError(404, '部署记录不存在')
    sendSuccess(res, row)
  })

  router.post('/:sessionId/:deploymentId/offline', async (req, res) => {
    const project = await findOwnProject(db, req.userId, req.params.sessionId)
    try {
      sendSuccess(res, await offlineDeployment(db, project.id, req.params.deploymentId))
    } catch (err) {
      throw new HttpError(404, err instanceof Error ? err.message : String(err))
    }
  })

  router.get('/:sessionId', async (req, res) => {
    const project = await findOwnProject(db, req.userId, req.params.sessionId)
    sendSuccess(res, await listDeployments(db, project.id))
  })

  return router
}
