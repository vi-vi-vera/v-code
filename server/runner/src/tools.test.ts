import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { buildToolOptions, demoMcpSource, safeSkillName, skillHome, stageSkills } from './tools.js'

const homes: string[] = []

async function tempHome() {
  const dir = await mkdtemp(path.join(tmpdir(), 'vcode-tools-'))
  homes.push(dir)
  return dir
}

afterEach(async () => {
  for (const dir of homes.splice(0)) await rm(dir, { recursive: true, force: true })
})

describe('本轮工具注入', () => {
  it('技能名只允许 vcode- 前缀的安全字符，挡住路径穿越', () => {
    expect(safeSkillName('vcode-static-page')).toBe('vcode-static-page')
    for (const bad of ['../evil', 'vcode-a/b', 'evil', '/tmp/x', `vcode-${'a'.repeat(60)}`]) {
      expect(() => safeSkillName(bad)).toThrow('非法技能名')
    }
  })

  it('每轮先清掉上一轮的技能目录，再写入本轮勾选的 SKILL.md', async () => {
    const home = await tempHome()
    const dir = skillHome(home)
    await mkdir(path.join(dir, 'vcode-old'), { recursive: true })
    await writeFile(path.join(dir, 'vcode-old', 'SKILL.md'), 'old')
    await mkdir(path.join(dir, 'other-plugin'), { recursive: true })
    await writeFile(path.join(dir, 'other-plugin', 'SKILL.md'), 'keep')

    await stageSkills([{ name: 'vcode-new', content: 'new-content' }], home)

    expect((await readdir(dir)).sort()).toEqual(['other-plugin', 'vcode-new'])
    expect(await readFile(path.join(dir, 'vcode-new', 'SKILL.md'), 'utf8')).toBe('new-content')
  })

  it('零勾选时保持 SDK 隔离模式，且不带 mcpServers', async () => {
    const options = await buildToolOptions({ prompt: 'hi', model: 'm' }, await tempHome())
    expect(options.settingSources).toEqual([])
    expect(options.mcpServers).toBeUndefined()
  })

  it('勾选 Skill 时切换成 user 配置源并落盘', async () => {
    const home = await tempHome()
    const content = '---\nname: vcode-static-page\n---\n规则\n'
    const options = await buildToolOptions({ prompt: 'hi', model: 'm', skills: [{ name: 'vcode-static-page', content }] }, home)
    expect(options.settingSources).toEqual(['user'])
    expect(await readFile(path.join(skillHome(home), 'vcode-static-page', 'SKILL.md'), 'utf8')).toBe(content)
  })

  it('MCP 配置原样透传，内置演示脚本实现 initialize / tools/list / tools/call', async () => {
    const servers = { custom: { command: 'node', args: ['/workspace/mcp.mjs'], env: { FOO: 'bar' } } }
    const options = await buildToolOptions({ prompt: 'hi', model: 'm', mcpServers: servers }, await tempHome())
    expect(options.mcpServers).toEqual(servers)
    expect(options.settingSources).toEqual([])
    for (const method of ['initialize', 'tools/list', 'tools/call']) expect(demoMcpSource).toContain(method)
  })
})
