import { existsSync } from 'node:fs'
import { recoverStaleRuns } from './agent/recovery.js'
import { createApp } from './app.js'
import { createAuthService } from './auth/service.js'
import { loadEnv } from './config/env.js'
import { createDb } from './db/client.js'
import { recoverStaleDeployments } from './deploy/service.js'
import { recoverStaleImportJobs } from './git/import.js'
import { DockerSandboxProvider } from './sandbox/docker.js'
import { createSessionStoreRepository } from './session-store/repository.js'
import { createSessionStoreTokens } from './session-store/token.js'

if (existsSync('.env')) {
  process.loadEnvFile('.env')
}

const env = loadEnv()
const { db } = createDb(env.DATABASE_URL)
const sandbox = new DockerSandboxProvider({ image: env.SANDBOX_IMAGE, network: env.SANDBOX_NETWORK })

// 上次进程遗留的 running 轮次：标失败并停掉沙箱里残留的 runner（失败不影响服务启动）
void recoverStaleRuns(db, sandbox).catch((err) => console.error('[startup] recover stale runs failed', err))
// 上次进程遗留的 building 部署记录：标失败，避免前端永远轮询
void recoverStaleDeployments(db).catch((err) => console.error('[startup] recover stale deployments failed', err))
// 上次进程遗留的 pending/running 导入任务：标失败，避免前端永远轮询
void recoverStaleImportJobs(db).catch((err) => console.error('[startup] recover stale imports failed', err))

const auth =
  env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET
    ? createAuthService({
        db,
        clientId: env.GITHUB_CLIENT_ID,
        clientSecret: env.GITHUB_CLIENT_SECRET,
        appBaseUrl: env.APP_BASE_URL,
      })
    : undefined
if (!auth) console.warn('[auth] 未配置完整的 GitHub OAuth 凭据，仍使用本地占位用户')

createApp({
  db,
  sandbox,
  auth,
  gateway: { baseUrl: env.ANTHROPIC_BASE_URL, authToken: env.ANTHROPIC_AUTH_TOKEN },
  model: env.ANTHROPIC_MODEL,
  sessionStore: createSessionStoreRepository(db),
  tokens: createSessionStoreTokens(env.SESSION_STORE_TOKEN_SECRET),
  sandboxCallbackBaseUrl: env.SANDBOX_CALLBACK_BASE_URL,
}).listen(env.PORT, () => {
  console.log(`server listening on http://localhost:${env.PORT}`)
})
