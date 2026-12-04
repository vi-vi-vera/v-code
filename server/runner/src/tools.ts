import { mkdir, readdir, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { Options } from '@anthropic-ai/claude-agent-sdk'
import { DEMO_MCP_PATH, type AgentRunInput } from '../../src/agent-event.js'

/**
 * 把本轮勾选的 MCP / Skill 变成 Claude Agent SDK 的启动选项。
 *
 * 真实沙箱实测结论（2026-12-03）：
 * - `settingSources: []` 下 SDK 看不到手写的 SKILL.md；改成 `['user']` 即可发现，
 *   且不需要传 `skills` 过滤器，SDK 内置技能仍然可用。
 * - `mcpServers` 在隔离模式下也能连上，工具名形如 `mcp__{name}__{tool}`。
 * 因此只有勾选了 Skill 才切换 settingSources，零勾选时行为与第 12 步完全一致。
 */

/** 我们管理的 Skill 目录前缀：每轮先清理，避免上一轮勾过的技能残留 */
const SKILL_PREFIX = 'vcode-'
const SKILL_NAME = /^vcode-[a-zA-Z0-9-]{1,56}$/

/** 内置演示 MCP server：只实现 initialize / tools/list / tools/call，不引第三方依赖 */
export const demoMcpSource = String.raw`let buffer = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk) => {
  buffer += chunk
  let index
  while ((index = buffer.indexOf('\n')) !== -1) {
    const line = buffer.slice(0, index).trim()
    buffer = buffer.slice(index + 1)
    if (!line) continue
    let request
    try { request = JSON.parse(line) } catch { continue }
    handle(request)
  }
})

const tools = [
  { name: 'ping', description: '返回 PONG，用来验证 MCP 链路', inputSchema: { type: 'object', properties: {} } },
  { name: 'echo', description: '原样回显 text', inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] } },
]

function send(payload) { process.stdout.write(JSON.stringify(payload) + '\n') }

function handle(request) {
  const { id, method, params } = request
  if (typeof id === 'undefined') return
  if (method === 'initialize') {
    send({ jsonrpc: '2.0', id, result: {
      protocolVersion: params && params.protocolVersion ? params.protocolVersion : '2025-06-18',
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: 'vcode-demo', version: '0.1.0' },
    } })
    return
  }
  if (method === 'tools/list') {
    send({ jsonrpc: '2.0', id, result: { tools } })
    return
  }
  if (method === 'tools/call') {
    const text = params && params.name === 'echo' ? String(params.arguments && params.arguments.text || '') : 'PONG'
    send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text }] } })
    return
  }
  send({ jsonrpc: '2.0', id, result: {} })
}
`

export function safeSkillName(name: string) {
  // 名字直接当目录名，必须挡住 ../、绝对路径与非法字符
  if (!SKILL_NAME.test(name)) throw new Error(`非法技能名：${name}`)
  return name
}

export function skillHome(home = os.homedir()) {
  return path.join(home, '.claude', 'skills')
}

/** 清掉上一轮写进 home 的技能，再把本轮勾选的写成 SKILL.md（对应源码 bundled-skills 的落盘） */
export async function stageSkills(skills: NonNullable<AgentRunInput['skills']>, home = os.homedir()) {
  const dir = skillHome(home)
  await mkdir(dir, { recursive: true })
  const entries = await readdir(dir, { withFileTypes: true })
  for (const entry of entries) {
    if (entry.isDirectory() && entry.name.startsWith(SKILL_PREFIX)) {
      await rm(path.join(dir, entry.name), { recursive: true, force: true })
    }
  }
  for (const skill of skills) {
    const target = path.join(dir, safeSkillName(skill.name))
    await mkdir(target, { recursive: true })
    await writeFile(path.join(target, 'SKILL.md'), skill.content, 'utf8')
  }
}

/** 内置演示连接器按需落盘到 /tmp，不污染 /workspace（文件树 / 版本快照 / 发布产物都看不到它） */
export async function ensureDemoMcp() {
  await mkdir(path.dirname(DEMO_MCP_PATH), { recursive: true })
  await writeFile(DEMO_MCP_PATH, demoMcpSource, 'utf8')
}

export async function buildToolOptions(
  input: AgentRunInput,
  home = os.homedir(),
): Promise<Partial<Pick<Options, 'mcpServers' | 'settingSources'>>> {
  const options: Partial<Pick<Options, 'mcpServers' | 'settingSources'>> = {}
  const servers = input.mcpServers ?? {}
  if (Object.keys(servers).length > 0) {
    if (Object.values(servers).some((server) => server.args?.includes(DEMO_MCP_PATH))) await ensureDemoMcp()
    options.mcpServers = servers
  }
  await stageSkills(input.skills ?? [], home)
  options.settingSources = input.skills?.length ? ['user'] : []
  return options
}
