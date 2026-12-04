# 第 13a 步：给 AI 装「外接设备」和「操作手册」（MCP / Skill，后端）

这一步做完后端：用户可以安装 MCP 连接器与 Skill，发消息时勾选其中几个，这一轮的 AI 就真的能用上它们。前端界面留到第 13b 步。

## 先用生活里的话讲清楚

沙箱里的 AI 像一台只装了基础工具的电脑：

- **MCP 连接器**＝外接设备。插上一个「演示设备」后，AI 多了一个可以调用的工具（比如问它 `ping`，它回 `PONG`）。现实里的 MCP 可以接数据库、文件系统、公司内部服务等。
- **Skill**＝一本操作手册。写清楚「遇到这类事情按这几步做」，AI 需要时翻开照做。
- **用户级安装**＝设备与手册挂在「你这个账号」上，不是挂在某个项目上；换项目还在，别人也看不到。

一句话说链路：**点安装 → 记在数据库 → 发消息时勾选 → 后端核对是谁的、还在不在 → 把设备清单和手册正文放进给沙箱的包裹 → runner 把手册摆到书架、把设备插上 → AI 开工。**

## MCP 是什么，为什么不用自己写协议

MCP（Model Context Protocol）是一套约定：一个独立的小程序按固定格式告诉 AI「我有哪些工具、每个工具怎么调用」，AI 按格式调用它。因为格式是公开的，生态里现成的连接器很多。

我们用的 Claude Agent SDK 已经内置了这套协议，启动 AI 时传一个 `mcpServers` 配置就行：

```ts
options.mcpServers = {
  'vcode-demo': { command: 'node', args: ['/tmp/vcode-mcp/demo.mjs'] },
}
```

SDK 会自己把 `node /tmp/vcode-mcp/demo.mjs` 跑起来、问它有哪些工具，工具名变成 `mcp__vcode-demo__ping`。我们只负责保存配置，不解析协议。本步内置的演示连接器是一个几十行的 Node 脚本（只实现 `initialize`、`tools/list`、`tools/call`），不引第三方包，离线也能验证。

## Skill 是什么，为什么写文件而不是拼进提示词

SDK 原生支持 Skill：把带 frontmatter 的 `SKILL.md` 放到约定目录，AI 会在需要时通过 `Skill` 工具翻开它。所以我们不把手册正文硬塞进系统提示词，而是写文件——这样和源码的做法一致，长手册也不会每轮都占提示词空间。

Skill 文件长这样：

```
---
name: vcode-static-page
description: 生成纯静态网页时的结构与路径规范
---

使用本技能时，回答开头先写 [静态网页规范]，然后按下面的规则执行：
1. 入口固定为 /workspace/index.html ...
```

## 真实沙箱先验证，再写实现（本步最大的坑）

原来的 runner 为了「行为只由参数决定」，启动时写的是 `settingSources: []`，意思是**不读沙箱里任何磁盘配置**。那么手写的 Skill 文件会不会被看到？我们没有猜，先在真实 Docker 容器里跑了七组对照，直接看 SDK 初始化消息里的 `skills` 和 `mcp_servers`：

| 设置 | 能不能看到手写的 Skill | MCP 能不能连上 |
|---|---|---|
| `settingSources: []` | 看不到 | 能 |
| `settingSources: ['user']` | 能看到 | 能 |
| `settingSources: ['project']` | 能看到 | 能 |
| `['user']` + `skills: ['名字']` | 能看到 | 能 |

结论与取舍：

1. **只有勾选了 Skill 才把 `settingSources` 切成 `['user']`**；零勾选时仍是 `[]`，第 12 步的行为一点不变。
2. 不传 `skills` 过滤器。实测空数组和不传都不会过滤，而传名字会把 SDK 自带的技能也挡掉；不如让 SDK 按默认方式发现，我们只控制「书架上放哪几本」。
3. **每轮先清掉上一轮写过的 `vcode-*` 目录**，否则没勾选的手册还留在书架上，会被 AI 看到。
4. MCP 不受 `settingSources` 影响，配置直接透传即可。

## 数据存在哪、怎么隔离

迁移 `0007_user_tools.sql` 加了两张表（0000～0006 已推送，不能改，只能追加）：

- `mcp_installations`：用户 id、连接器名、命令、参数、环境变量、状态。
- `skill_installations`：用户 id、技能 id、名字、**SKILL.md 正文快照**、状态。

三个细节：

- **正文快照**：安装时把内置目录里的手册内容复制进数据库，运行时不再依赖目录常量；以后改内置目录不会影响已安装的用户。
- **软删**：删除只是把 `status` 改成 `uninstalled`，和源码一致；重复安装按「用户 + 名字」覆盖回 `installed`，不会装出两条。
- **命令白名单**：自定义 MCP 的第一条命令必须和预览清单共用同一份白名单（`npm`、`npx`、`node`、`python`……），参数不走 shell，仍禁止换行与空字节。首版不存密钥，`env` 只放普通值。

内置目录是代码常量：1 个可离线验证的演示连接器 + 3 个教学用 Skill（静态网页规范、预览自查、变更说明）。源码的目录来自数据库、技能市场和对象存储 zip，这些内部依赖个人项目用不上，所以有意裁掉。

## 一轮消息是怎么走通的

1. 请求体多了两个数组：`selectedMcpInstallationIds`、`selectedSkillIds`（字段名与源码一致，最多各 20 个）。
2. 路由先调 `resolveSelectedTools()`：按当前用户 id + `installed` 状态查库，**少一条就整轮 400**，不会白开一轮对话。
3. 结果放进 `AgentRunInput`（server → runner 的 stdin JSON 协议，见第 5 步）：`mcpServers` 是配置字典，`skills` 是手册列表。
4. runner 启动前：`stageSkills()` 清旧目录、写新的 `SKILL.md` 到沙箱 `~/.claude/skills/`；`ensureDemoMcp()` 把演示连接器脚本写到 `/tmp`。两处都**不在 `/workspace`**，所以不会混进文件树、版本快照或发布产物。
5. `buildToolOptions()` 生成 SDK 选项，`query()` 启动 AI。

## 亲手试一遍（后端接口）

```bash
# 1) 装一个内置连接器、一本手册
curl -X POST http://localhost:4000/api/agent/mcps/install \
  -H 'content-type: application/json' -d '{"catalogId":"demo"}'
curl -X POST http://localhost:4000/api/agent/skills/install \
  -H 'content-type: application/json' -d '{"skillId":"static-page"}'

# 2) 查已安装，记下 installationId
curl http://localhost:4000/api/agent/mcps/installed
curl http://localhost:4000/api/agent/skills/installed

# 3) 发消息时勾选（sessionId 是项目 id；-N 边收边看 SSE）
curl -N -X POST http://localhost:4000/api/agent/sandbox/chat \
  -H 'content-type: application/json' \
  -d '{"sessionId":"<项目 id>","prompt":"调用 ping 工具，再按静态网页规范回答",
       "selectedMcpInstallationIds":["<MCP 安装 id>"],
       "selectedSkillIds":["<Skill 安装 id>"]}'
```

真实 Docker 沙箱跑出来的结果：AI 先 `ToolSearch` 找到 `mcp__vcode-demo__ping`、调用后拿到 `PONG`，回答就是 `PONG`；另一轮里 AI 调用 `Skill` 工具「Launching skill: vcode-static-page」，回答开头带上 `[静态网页规范]` 并列出三条规则。

## 验证清单

- 新单测：server 6 个（目录 / 安装 / 重复安装 / 软删 / 白名单 / 归属隔离 / 勾选进 stdin / 非法 id 400），runner 5 个（技能名防路径穿越、每轮清旧目录、零勾选保持隔离、勾选切 `user`、MCP 透传）。
- 全量：server **154 通过 / 1 跳过**、web **68 通过**、runner **20 通过**；三端 tsc、server / runner / web build 都过；`drizzle-kit generate` 显示 No schema changes；`git diff --check` 干净。
- 真实验证：重建 `v-code-sandbox:dev` 镜像后，两轮真实模型对话分别确认 MCP 工具调用与 Skill 生效。

## 限制与下一步

- 首版只支持 stdio 类型的 MCP，不支持 http/sse；自定义连接器能否跑起来取决于沙箱里有没有对应命令与网络。
- 没有密钥加密，不要在 `env` 里填真实密钥；没有技能市场、分类、zip 多文件、项目默认与会话继承。
- 这一轮勾选只在这一轮生效，不会自动带到下一轮；界面要自己重新勾选。
- **13b 前端**：工具箱弹窗（连接器 / 技能两个 tab）、输入框 chips、安装表单、把两个 id 数组塞进 `useAgent` 的请求体。

## 和源码的对应关系

源码里这一块叫 MCP / Skill 用户级安装：8 张表、`/api/agent/mcps|skills/*` 接口、`selectedSkillIds` / `selectedMcpInstallationIds` 请求字段、`sandbox-runner.service.ts` 把配置写进 SDK `options.mcpServers`、`bundled-skills.service.ts` 把 SKILL.md 落到沙箱家目录——本步都对齐了。裁掉的是 COS zip、技能市场、密钥加密、项目/会话 toolDefaults，以及被注释掉的 MCP 前端入口（留给 13b）。
