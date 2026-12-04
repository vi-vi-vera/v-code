import express from 'express'
import { createChatService, SESSION_STORE_PATH, type ChatDeps } from './agent/chat.js'
import { errorHandler, notFoundHandler } from './http.js'
import { localUser } from './middleware/local-user.js'
import { createAgentRouter, createConversationsRouter } from './routes/agent.js'
import { createDeployRouter } from './routes/deploy.js'
import { createDeployStaticRouter } from './routes/deploy-static.js'
import { createGitImportRouter } from './routes/git-import.js'
import { createHealthRouter } from './routes/health.js'
import { createProjectsRouter } from './routes/projects.js'
import { createPreviewRouter, createPreviewProxyRouter } from './routes/preview.js'
import { createSessionsRouter } from './routes/sessions.js'
import { createToolsRouter } from './routes/tools.js'
import { createUsageRouter } from './routes/usage.js'
import { createVersionsRouter } from './routes/versions.js'
import { createWorkspacesRouter } from './routes/workspaces.js'
import { createSessionStoreRouter } from './session-store/routes.js'

export function createApp(deps: ChatDeps) {
  const app = express()
  app.disable('x-powered-by')
  // 会话记录一批可能较大（工具输出等），回调接口放宽到 20mb
  app.use(SESSION_STORE_PATH, express.json({ limit: '20mb' }))
  // 保存代码文件时正文可能比普通接口大，单独放宽到 5mb（其余接口仍是 1mb）
  app.use('/api/workspaces/files/sync', express.json({ limit: '5mb' }))
  app.use(express.json({ limit: '1mb' }))

  const chat = createChatService(deps)

  app.use('/api/health', createHealthRouter(deps.db))
  // 沙箱回调接口：身份由 token 决定，不经过用户中间件
  app.use(SESSION_STORE_PATH, createSessionStoreRouter(deps.sessionStore, deps.tokens))

  if (deps.auth) {
    // 登录相关接口自己判断身份，其余 /api 接口都要带会话 cookie
    app.use('/api/auth', deps.auth.router)
    app.use('/api', deps.auth.middleware)
  } else {
    app.use('/api', localUser(deps.db))
  }
  app.use('/api/projects', createProjectsRouter(deps.db))
  // Git 导入：POST /import-git 立即返回 202，clone 在后台跑（列表接口带状态给前端轮询）
  app.use('/api/projects', createGitImportRouter(deps.db, deps.sandbox))
  // 版本列表 / diff 是只读的，放在会话路由之前，保证 /versions/diff 不会被 :versionId 吞掉
  app.use('/api/sessions', createVersionsRouter(deps.db))
  app.use('/api/sessions', createSessionsRouter(deps.db, deps.sandbox, chat))
  app.use('/api/workspaces', createWorkspacesRouter(deps.db, deps.sandbox, chat))
  app.use('/api/preview', createPreviewRouter(deps.db, deps.sandbox))
  app.use('/api/deploy', createDeployRouter(deps.db, deps.sandbox, chat))
  app.use('/api/agent', createToolsRouter(deps.db))
  app.use('/api/agent', createAgentRouter(chat, deps.db))
  app.use('/api/usage', createUsageRouter(deps.db))
  app.use('/api/conversations', createConversationsRouter(chat))

  // 预览页面与资源走 /preview（不是 /api），单独挂同一套会话鉴权
  if (deps.auth) app.use('/preview', deps.auth.middleware)
  else app.use('/preview', localUser(deps.db))
  app.use('/preview', createPreviewProxyRouter(deps.db, deps.sandbox))

  // 已发布的站点对外公开：不挂会话鉴权，任何人都可按地址访问
  app.use('/deploy', createDeployStaticRouter(deps.db))

  app.use(notFoundHandler)
  app.use(errorHandler)

  return app
}
