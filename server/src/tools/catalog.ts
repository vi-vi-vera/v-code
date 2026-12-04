import { z } from 'zod'
import { DEMO_MCP_PATH } from '../agent-event.js'

/**
 * 内置目录（对应源码 mcp_catalogs / skill_catalogs）。
 * 源码的目录来自数据库 + 技能市场 / COS zip；这里只用代码常量，避免引入对象存储与外部服务。
 */

export type McpCatalogItem = {
  catalogId: string
  name: string
  description: string
  command: string
  args: string[]
}

/** 只放一个可离线验证的演示连接器；其它 MCP 通过自定义安装填 stdio 命令。 */
export const MCP_CATALOG: McpCatalogItem[] = [
  {
    catalogId: 'demo',
    name: 'vcode-demo',
    description: '内置演示连接器：ping 返回 PONG、echo 原样回显，用来验证 MCP 链路',
    command: 'node',
    args: [DEMO_MCP_PATH],
  },
]

export type SkillCatalogItem = {
  skillId: string
  name: string
  description: string
  content: string
}

function skillFile(name: string, description: string, marker: string, rules: string[]) {
  return [
    '---',
    `name: ${name}`,
    `description: ${description}`,
    '---',
    '',
    `使用本技能时，回答开头先写 ${marker}，然后按下面的规则执行：`,
    '',
    ...rules.map((rule, index) => `${index + 1}. ${rule}`),
    '',
  ].join('\n')
}

export const SKILL_CATALOG: SkillCatalogItem[] = [
  {
    skillId: 'static-page',
    name: 'vcode-static-page',
    description: '生成纯静态网页时的结构与路径规范',
    content: skillFile('vcode-static-page', '生成纯静态网页时的结构与路径规范', '[静态网页规范]', [
      '入口固定为 /workspace/index.html，CSS / JS / 图片一律用相对路径。',
      '不引入需要 npm install 或构建才能运行的框架。',
      '页面里的链接与资源不要以 / 开头，否则预览与发布时取不到。',
    ]),
  },
  {
    skillId: 'preview-check',
    name: 'vcode-preview-check',
    description: '预览或发布之前逐项自查项目是否可运行',
    content: skillFile('vcode-preview-check', '预览或发布之前逐项自查项目是否可运行', '[预览自查]', [
      '有开发服务器时确认 .vcode.json 的 install / run / port 齐全，服务监听 0.0.0.0:3000。',
      'Vite 项目的 run 末尾要带 --base /preview/__PROJECT_ID__/。',
      '需要构建的项目确认 build 与 outputDir，纯静态项目不需要 build。',
    ]),
  },
  {
    skillId: 'release-notes',
    name: 'vcode-release-notes',
    description: '把本轮改动整理成简短的变更说明',
    content: skillFile('vcode-release-notes', '把本轮改动整理成简短的变更说明', '[变更说明]', [
      '按「改了什么 / 怎么验证 / 有什么限制」三段写，每段不超过三条。',
      '验证部分要写实际跑过的命令或页面效果，不写推测。',
      '不确定的地方明确标注「未验证」。',
    ]),
  },
]

export const findMcpCatalog = (catalogId: string) => MCP_CATALOG.find((item) => item.catalogId === catalogId)
export const findSkillCatalog = (skillId: string) => SKILL_CATALOG.find((item) => item.skillId === skillId)

/** 自定义 MCP：命令必须落在预览清单的同一份白名单里，参数不经 shell，但仍禁止换行与空字节 */
export const customMcpBody = z.object({
  name: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .regex(/^[a-zA-Z][a-zA-Z0-9_-]*$/, '连接器名只能用字母、数字、- 和 _，且以字母开头'),
  command: z.string().trim().min(1).max(64),
  args: z.array(z.string().max(500)).max(30).default([]),
  env: z.record(z.string(), z.string()).default({}),
})
