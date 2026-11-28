import { z } from 'zod'

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  SANDBOX_IMAGE: z.string().min(1).default('v-code-sandbox:dev'),
  ANTHROPIC_BASE_URL: z.url(),
  ANTHROPIC_AUTH_TOKEN: z.string().min(1),
  ANTHROPIC_MODEL: z.string().min(1),
  /** 签发会话记录回调 token 的密钥，至少 32 个字符；线上务必换成随机值 */
  SESSION_STORE_TOKEN_SECRET: z.string().min(32),
  /** 沙箱里访问后端的地址。本地 Docker 沙箱通过 host.docker.internal 访问宿主机 */
  SANDBOX_CALLBACK_BASE_URL: z.url().optional(),
  /** 容器化部署时，把沙箱容器加入这个 Docker 网络，使它能用服务名访问后端 */
  SANDBOX_NETWORK: z.string().min(1).optional(),
})

export type Env = z.infer<typeof envSchema> & { SANDBOX_CALLBACK_BASE_URL: string }

export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const result = envSchema.safeParse(source)
  if (!result.success) {
    throw new Error(`Invalid environment variables:\n${z.prettifyError(result.error)}`)
  }
  const env = result.data
  return { ...env, SANDBOX_CALLBACK_BASE_URL: env.SANDBOX_CALLBACK_BASE_URL ?? `http://host.docker.internal:${env.PORT}` }
}
