import { request as httpRequest } from 'node:http'
import { Router } from 'express'
import type { Db } from '../db/client.js'
import { sendSuccess } from '../http.js'
import { getPreviewStatus, peekPreviewState, startPreview, stopPreview } from '../preview/service.js'
import type { SandboxProvider } from '../sandbox/types.js'
import { findOwnProject } from './projects.js'

/**
 * 第 10b 步预览接口：
 *   GET  /api/preview/:sessionId          状态、URL、端口、错误
 *   POST /api/preview/:sessionId/start    启动（幂等）；?force=1 强制重启
 *   POST /api/preview/:sessionId/stop     停止
 *   ALL  /preview/:projectId/*            同源反代到沙箱里的 dev server
 *
 * 反代不走 /api，所以 app.ts 会单独给它挂同一套会话鉴权中间件。
 */

export function createPreviewRouter(db: Db, sandbox: SandboxProvider) {
  const router = Router()

  router.get('/:sessionId', async (req, res) => {
    const project = await findOwnProject(db, req.userId, req.params.sessionId)
    sendSuccess(res, await getPreviewStatus(sandbox, project.id))
  })

  router.post('/:sessionId/start', async (req, res) => {
    const project = await findOwnProject(db, req.userId, req.params.sessionId)
    const force = req.query.force === '1' || req.query.force === 'true'
    sendSuccess(res, await startPreview(sandbox, project.id, force))
  })

  router.post('/:sessionId/stop', async (req, res) => {
    const project = await findOwnProject(db, req.userId, req.params.sessionId)
    sendSuccess(res, await stopPreview(sandbox, project.id))
  })

  return router
}

/** 浏览器 → 平台（同源）→ 沙箱容器 IP:port。路径前缀 /preview/{projectId} 在转发前去掉 */
export function createPreviewProxyRouter(db: Db, sandbox: SandboxProvider) {
  const router = Router()

  router.use('/:projectId', async (req, res) => {
    const project = await findOwnProject(db, req.userId, req.params.projectId)
    const state = peekPreviewState(project.id)
    if (state.status !== 'running') {
      res.status(503).send('预览还没有启动，请在右侧预览面板点「启动预览」')
      return
    }
    const address = await sandbox.inspectAddress(project.id)
    if (!address) {
      res.status(502).send('沙箱不可达')
      return
    }
    if (req.headers.upgrade) {
      // 首版不代理 HMR 的 WebSocket；页面本身可用，改代码后点刷新即可
      res.status(404).end()
      return
    }

    const path = req.url.startsWith('/') ? req.url : `/${req.url}`
    const headers = { ...req.headers, host: `${address}:${state.port}` }
    delete headers.upgrade
    delete headers.connection
    const upstream = httpRequest(
      { hostname: address, port: state.port, path, method: req.method, headers },
      (upstreamRes) => {
        res.writeHead(upstreamRes.statusCode ?? 502, upstreamRes.headers)
        upstreamRes.pipe(res)
      },
    )
    upstream.on('error', () => {
      if (!res.headersSent) res.status(502).send('预览服务不可达')
      else res.end()
    })
    req.pipe(upstream)
  })

  return router
}
