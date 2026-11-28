import { existsSync } from 'node:fs'
import { recoverStaleRuns } from './agent/recovery.js'
import { createApp } from './app.js'
import { loadEnv } from './config/env.js'
import { createDb } from './db/client.js'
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

createApp({
  db,
  sandbox,
  gateway: { baseUrl: env.ANTHROPIC_BASE_URL, authToken: env.ANTHROPIC_AUTH_TOKEN },
  model: env.ANTHROPIC_MODEL,
  sessionStore: createSessionStoreRepository(db),
  tokens: createSessionStoreTokens(env.SESSION_STORE_TOKEN_SECRET),
  sandboxCallbackBaseUrl: env.SANDBOX_CALLBACK_BASE_URL,
}).listen(env.PORT, () => {
  console.log(`server listening on http://localhost:${env.PORT}`)
})
