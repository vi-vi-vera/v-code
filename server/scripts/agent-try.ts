import { randomUUID } from 'node:crypto'
import { runAgent } from '../src/agent/run-agent.js'
import { DockerSandboxProvider } from '../src/sandbox/docker.js'

/**
 * 手动体验：在一个临时沙箱里让 AI 执行一句提示词，把事件逐行打印出来。
 * 用法：pnpm agent:try "用 node 写一个打印 1 到 5 的脚本并运行它"
 */
process.loadEnvFile('.env')
const prompt = process.argv.slice(2).join(' ') || '用一句话介绍你自己'
const sandbox = new DockerSandboxProvider({ image: process.env.SANDBOX_IMAGE ?? 'v-code-sandbox:dev' })
const projectId = `try-${randomUUID().slice(0, 8)}`

await sandbox.ensure(projectId)
try {
  let lastDeltaType = ''
  for await (const e of runAgent({
    sandbox,
    projectId,
    input: { prompt, model: process.env.ANTHROPIC_MODEL! },
    gateway: { baseUrl: process.env.ANTHROPIC_BASE_URL!, authToken: process.env.ANTHROPIC_AUTH_TOKEN! },
  })) {
    if (e.type === 'text-delta' || e.type === 'reasoning-delta') {
      if (lastDeltaType !== e.type) process.stdout.write(`\n[${e.type === 'text-delta' ? '回复' : '思考'}] `)
      process.stdout.write(e.delta)
      lastDeltaType = e.type
      continue
    }
    lastDeltaType = ''
    if (e.type === 'tool-call') console.log(`\n[调用工具] ${e.toolName} ${JSON.stringify(e.input).slice(0, 200)}`)
    else if (e.type === 'tool-result') console.log(`[工具结果]${e.isError ? '（出错）' : ''} ${e.output.slice(0, 200)}`)
    else console.log(`\n[${e.type}] ${JSON.stringify(e)}`)
  }
} finally {
  await sandbox.remove(projectId)
}
