# v-code

一个可以自己部署的 AI 编码平台：在网页上用对话描述需求，AI Agent 在隔离的沙箱里写代码、运行项目，你可以实时预览效果、回退版本，并一键发布成网站。

> 项目处于早期开发阶段，目前完成了后端骨架、数据库、前端骨架、Docker 沙箱、沙箱内 AI、完整的聊天链路（网页上发消息、AI 回复逐字出现、思考过程与工具卡片、每轮耗时、历史保存）、刷新后继续显示、取消与每轮文件存档/恢复、GitHub 登录与会话鉴权、右侧工作区文件树与在线编辑（Monaco）、实时预览，以及一条命令的容器化部署。进度见下方[路线图](#路线图)。

## 它能做什么（目标）

- **对话写代码**：输入“做一个待办清单页面”，AI 自己创建文件、安装依赖、启动项目
- **沙箱隔离**：每个项目运行在独立的 Docker 容器里，AI 执行的命令不会影响宿主机
- **实时预览**：页面右侧直接看到正在运行的项目
- **文件与编辑器**：浏览文件树，用 Monaco 编辑器手动修改
- **版本管理**：每轮对话自动保存一个版本，可以查看改动、随时回退
- **一键部署**：把构建好的静态网站发布到一个独立子域名

## 整体架构

```
┌──────────────┐    HTTP / SSE     ┌──────────────┐   docker exec    ┌────────────────────┐
│   web 前端    │ ───────────────> │  server 后端  │ ───────────────> │  沙箱容器            │
│ React + Vite │ <─────────────── │   Express    │ <─────────────── │  runner（AI Agent）  │
└──────────────┘    流式消息        └──────┬───────┘   逐行事件输出     │  + 用户的项目代码     │
                                         │                         └────────────────────┘
                              ┌──────────┼──────────┐
                           PostgreSQL   Redis    S3 / MinIO
                           (数据)   (后续：续流) (后续：大文件存档)
```

- **web**：用户看到的页面，负责聊天、预览、文件、版本、部署等界面
- **server**：平台后端，负责账号、项目、对话记录，并管理沙箱
- **runner**：运行在沙箱里的 AI Agent 进程（代码在 `server/runner/`）。它只通过标准输入输出和后端通信，拿不到平台的密钥和数据库
- **当前只用 PostgreSQL**：刷新续传靠轮询账本、版本存档直接存数据库（20MB 上限）；Redis 与对象存储是规模变大之后的规划

## 技术栈

| 部分 | 选型 |
|---|---|
| 前端 | React 19、Vite、react-router 7、zustand、Tailwind CSS 4、shadcn/ui、Vercel AI SDK、Monaco |
| 后端 | Node.js 22、TypeScript、Express 5、zod、drizzle ORM |
| AI | Claude Agent SDK（通过中立接口封装，后续可接入其他运行时） |
| 存储 | PostgreSQL（当前）；Redis、S3 兼容存储为后续规划 |
| 沙箱 | 本地 Docker（后续支持 OpenSandbox） |
| 测试 | Vitest、Supertest |

## 目录结构

```
v-code/
├── server/              后端
│   ├── src/
│   │   ├── index.ts     启动入口
│   │   ├── app.ts       组装中间件和路由
│   │   ├── agent-event.ts  runner 与后端之间的事件协议
│   │   ├── agent/       一轮对话的流程：续接决策、启动 runner、转成 UI 消息流、增量落库、遗留清理
│   │   ├── auth/        GitHub OAuth 登录、会话表读写、requireAuth 中间件
│   │   ├── config/      环境变量读取与校验
│   │   ├── db/          表结构定义（含 auth_sessions）、数据库连接、迁移执行
│   │   ├── middleware/  未启用登录时的本地占位用户（测试与离线开发）
│   │   ├── sandbox/     沙箱接口与 Docker 实现（含工作区文件读写、容器 IP 查询）
│   │   ├── session-store/  AI 会话记录的存储：回调接口、签名 token
│   │   ├── version/     每轮结束后的文件存档打包与恢复、tar 解析与逐文件差异计算
│   │   ├── deploy/      静态网站发布：构建计划、产物解包、部署记录与站点地址
│   │   ├── tools/       MCP / Skill 内置目录、用户级安装记录与本轮勾选解析
│   │   ├── usage/       用量聚合：复用 conversations 的 token 字段，按用户/项目汇总
│   │   ├── git/         Git 导入：URL/分支白名单、后台 clone 任务、重启自愈、错误翻译
│   │   ├── workspace/   工作区路径校验、文本大小上限、忽略目录清单
│   │   ├── preview/     预览启动清单、dev server 状态与探活
│   │   ├── http.ts      统一的响应格式、错误处理和请求校验
│   │   └── routes/      接口：项目（含 Git 导入）、会话（含版本恢复）、工作区文件、预览、版本、发布、静态站点、工具安装、用量、聊天、取消
│   ├── runner/          运行在沙箱里的 AI 进程（含项目生成规则、本轮 MCP/Skill 注入，独立依赖，打包进沙箱镜像）
│   ├── docker/          沙箱镜像的 Dockerfile
│   ├── drizzle/         自动生成的数据库迁移 SQL
│   ├── scripts/         辅助脚本（启动本地数据库、执行迁移、体验 AI）
│   └── test/            自动化测试
├── web/                 前端
│   ├── index.html       页面入口
│   ├── vite.config.ts   开发服务器与代理配置
│   └── src/
│       ├── main.tsx     把 React 挂到页面上（含本地 Monaco 配置）
│       ├── monaco-setup.ts  本地打包 Monaco 编辑器与语法检查 worker
│       ├── App.tsx      登录守卫、路由与全局提示
│       ├── routes/      路由表：首页、项目列表、聊天页
│       ├── pages/       页面：Login、Homepage（含 Git 导入弹窗）、Projects（含用量概览卡片、导入状态徽标与轮询）、Chat（含思考、工具卡片、存档卡片、输入框工具下拉与右侧工作区：文件 / 预览 / 版本 / 发布）
│       ├── hooks/       useAgent：发送、流式接收、停止、刷新后轮询补齐
│       ├── stores/      全局状态（zustand）：会话、登录用户、本轮工具勾选
│       ├── services/api/  调用后端接口，统一解包响应（含用户级 MCP / Skill 安装、Git 导入、用量）
│       ├── components/  ui、ai-elements、UserMenu（当前用户与退出）
│       └── utils/       消息展开与合并、工具参数解析、耗时格式化
├── deploy/              部署：两个镜像、nginx 配置、compose 清单、一键部署与备份脚本
└── docs/
    ├── learn/           每一步开发涉及的知识点
    ├── model-gateway-research.md  模型网关选型调研
    └── deploy-research.md  平台部署选型与成本调研
```

## 快速开始

需要 Node.js 22 及以上版本、pnpm 和 Docker。

**1. 启动后端**

```bash
cd server
cp .env.example .env     # 填入模型网关地址/key、token 密钥；要登录再填 GitHub OAuth 的 Client ID/Secret
pnpm install             # 安装依赖
pnpm db:up               # 用 Docker 启动本地 PostgreSQL（端口 5433）
pnpm db:migrate          # 建表
pnpm sandbox:build       # 构建沙箱镜像（包含 runner）
pnpm dev                 # 启动开发服务（端口 4000），改代码后自动重启
```

体验一下 AI 在沙箱里干活：

```bash
pnpm agent:try "用 node 写一个打印 1 到 5 的脚本并运行它"
```

或者通过接口走一遍完整的聊天流程（`-N` 让 curl 边收边打印；不传 `threadId` 时后端用最近的线程，没有就新建）：

```bash
curl -X POST localhost:4000/api/projects -H 'content-type: application/json' -d '{"name":"demo"}'
curl -N -X POST localhost:4000/api/agent/sandbox/chat -H 'content-type: application/json' \
  -d '{"sessionId":"<项目ID>","prompt":"写一个 hello.txt"}'
```

### 后端接口

接口路径与原项目保持一致，其中 `sessionId` 就是项目 ID。

| 方法 | 路径 | 作用 |
|---|---|---|
| GET / POST | `/api/projects` | 列出（`limit`/`offset` 分页，置顶优先，每项带最近一次 Git 导入的 `importStatus` / `importError`）/ 新建项目 `{name?, prompt?}`（`prompt` 是首页输入的第一句话，进入聊天页后自动发出） |
| POST | `/api/projects/import-git` | 从公开 GitHub 仓库导入 `{url, branch?, name?}`；立即返回 202（项目 + `jobId` + `pending`），clone 在后台跑，前端按列表状态轮询；失败保留项目并显示原因 |
| PATCH | `/api/projects/:projectId` | 改名 `{name}` / 置顶 `{pinned}` |
| POST | `/api/projects/:projectId/threads` | 新建线程 |
| GET | `/api/sessions/:sessionId?threadId=` | 项目详情、首句 `prompt` 与是否自动发送 `initialPromptState`、线程列表、当前线程的对话与消息（含每轮 `checkpoint` 存档）、流状态；`threadId=new` 返回空草稿 |
| DELETE | `/api/sessions/:sessionId` | 删除项目（连同沙箱） |
| GET | `/api/sessions/:sessionId/versions` | 版本列表（按时间倒序，含父版本、状态、文件数、耗时、差异是否就绪、每轮首句标题） |
| GET | `/api/sessions/:sessionId/versions/diff?to=&from=&filePath=` | 两个版本的逐文件差异；默认与父版本比，带 `filePath` 才返回该文件的新旧正文 |
| POST | `/api/sessions/:sessionId/versions/:versionId/restore` | 把某一轮的文件存档覆盖写回沙箱（同名文件被覆盖，之后新建的文件保留；项目里有轮次在跑时返回 423） |
| POST | `/api/workspaces/files/list` | 列出沙箱工作区的文件（平铺路径 + 大小，过滤依赖与构建目录） |
| POST | `/api/workspaces/files/read` | 读取单个文本文件 `{sessionId, path}`；二进制文件拒绝，超过 1MB 只返回前 1MB |
| POST | `/api/workspaces/files/sync` | 批量保存 / 删除 `{sessionId, files?, deletedPaths?}`；AI 正在运行时返回 423，逐个文件返回结果 |
| GET | `/api/preview/:sessionId` | 实时预览状态、URL、端口与错误；`running` 时顺带探活 |
| POST | `/api/preview/:sessionId/start` | 按启动清单后台拉起 dev server（幂等）；`?force=1` 重启 |
| POST | `/api/preview/:sessionId/stop` | 停止预览服务 |
| ALL | `/preview/:projectId/*` | 同源反代到沙箱 dev server，iframe 用；未启动 503、沙箱不可达 502 |
| POST | `/api/deploy/:sessionId` | 一键发布静态站点（202 立刻返回 building 记录，后台构建；项目有对话在跑时 423） |
| GET | `/api/deploy/:sessionId` | 部署历史、站点地址与当前生效记录 |
| GET | `/api/deploy/:sessionId/status/:deploymentId` | 轮询构建状态（`building` / `success` / `failed` / `offline`） |
| POST | `/api/deploy/:sessionId/:deploymentId/offline` | 下线站点（历史与产物保留） |
| GET | `/deploy/:hash/*` | 已发布站点的静态文件，**不需要登录**；HTML 补前缀与 `<base>`，SPA 回退到 index.html |
| GET | `/api/agent/mcps/catalog` / `/api/agent/skills/catalog` | 内置 MCP 连接器 / Skill 目录（Skill 目录不下发正文） |
| GET | `/api/agent/mcps/installed` / `/api/agent/skills/installed` | 当前用户已安装的连接器 / 技能（不含别人的记录，也不含 Skill 正文） |
| POST | `/api/agent/mcps/install` | 按目录安装 `{catalogId}`；重复安装覆盖回已安装 |
| POST | `/api/agent/mcps/install-custom` | 自定义 stdio 连接器 `{name, command, args?, env?}`；命令必须在预览清单白名单内 |
| POST | `/api/agent/skills/install` | 按目录安装 `{skillId}`；SKILL.md 正文快照存数据库 |
| DELETE | `/api/agent/mcps/install/:installationId` / `/api/agent/skills/install/:installationId` | 移除安装（软删） |
| POST | `/api/agent/sandbox/chat` | 发送消息 `{sessionId, threadId?, prompt, model?, selectedMcpInstallationIds?, selectedSkillIds?}`，以 SSE 流式返回（Vercel AI SDK UI 消息流）。两个 `selected*` 是本轮勾选的安装 id，必须属于当前用户且仍已安装，否则 400。`threadId` 不传用最近的线程，传 `new` 新建线程；结束块带回 `threadId`。项目里已有一轮在跑时返回 423 |
| POST | `/api/conversations/:conversationId/cancel` | 取消正在运行的一轮 |
| GET | `/api/usage/summary?days=` | 当前用户的用量汇总：轮次、输入 / 输出 / 缓存读 token、总耗时（只算正常结束的轮次）、按项目分组与最近 20 轮明细；`days` 省略为全部历史（1～365） |
| POST | `/api/agent/sandbox/claude-session-store/*` | 沙箱内 runner 回调用，读写 AI 会话记录（凭签名 token 访问） |
| GET | `/api/auth/github` | 生成 state 后 302 跳到 GitHub 授权页 |
| GET | `/api/auth/github/callback` | 校验 state、用 code 换 token、建/更新用户并发会话 cookie，跳回首页 |
| GET | `/api/auth/me` | 返回当前用户；未登录 401 |
| POST | `/api/auth/logout` | 删除服务端会话并清 cookie |

除白名单（`/api/health`、沙箱回调、`/api/auth/*`）外，所有 `/api` 接口都要带登录后的会话 cookie，未登录返回 401。预览路径 `/preview/*` 也走同一套会话鉴权（同源 iframe 自动带 cookie）。

普通接口统一返回 `{ code: 0, status: 'success', data }`，失败返回 `{ code: 1, status: 'error', message }`。
登录功能完成之前，所有请求都视为同一个本地用户。

**2. 启动前端**（另开一个终端）

```bash
cd web
pnpm install
pnpm dev                 # 启动开发服务（端口 5173）
```

浏览器打开 http://localhost:5173 ，在首页输入一句话（例如“做一个待办清单网页”）并按 Enter：会自动新建项目、进入聊天页、发出这句话，AI 的回复逐字出现。
如果服务运行在远程机器上，把 `localhost` 换成那台机器的 IP。

前端通过开发代理访问后端：页面请求 `/api/...` 时，Vite 会把请求转发到 `http://localhost:4000`。
后端不在这个地址时，在 `web/.env.local` 里设置 `API_PROXY_TARGET`。

其他命令：

```bash
# server/ 目录
pnpm test                       # 运行测试（需要先 pnpm db:up 和 pnpm sandbox:build）
pnpm typecheck                  # 类型检查
pnpm db:generate --name xxx     # 修改表结构后生成新的迁移
pnpm build && pnpm start        # 编译并以生产方式运行
RUN_LLM_TESTS=1 ./node_modules/.bin/vitest run test/agent.e2e.test.ts   # 真实调用模型的端到端测试（会产生费用）

# server/runner/ 目录
pnpm test                       # runner 的单元测试

# web/ 目录
pnpm test                       # 运行组件测试
pnpm typecheck                  # 类型检查
pnpm build                      # 打包到 dist/
```

**3. 一条命令部署（可选）**

```bash
cd deploy
cp .env.example .env    # 填入真实配置；这个文件不会提交
./deploy.sh             # 构建镜像并启动全部容器
./backup.sh             # 备份数据库
```

浏览器打开 `http://<机器IP>:8080`，用 GitHub 账号登录（第 7 步的临时密码门已移除）。需要在 GitHub OAuth App 里把回调地址填成 `http://<机器IP>:8080/api/auth/github/callback`；需要 Docker 与 `docker compose` 插件。原理与常见坑见 [第 7 步学习文档](docs/learn/07-platform-deploy.md) 与 [第 9 步学习文档](docs/learn/09-github-login.md)。

## 配置

所有配置都通过环境变量传入。

**后端**（模板见 `server/.env.example`）

| 变量 | 说明 | 默认值 |
|---|---|---|
| `NODE_ENV` | 运行环境：development / test / production | development |
| `PORT` | 后端监听端口 | 4000 |
| `DATABASE_URL` | PostgreSQL 连接地址，必填。上线时改成线上数据库地址即可 | 无 |
| `ANTHROPIC_BASE_URL` | 模型网关地址，需支持 Anthropic Messages 协议，不带 `/v1` | 无 |
| `ANTHROPIC_AUTH_TOKEN` | 模型网关的 key | 无 |
| `ANTHROPIC_MODEL` | 模型名 | 无 |
| `SANDBOX_IMAGE` | 沙箱使用的 Docker 镜像 | v-code-sandbox:dev |
| `SESSION_STORE_TOKEN_SECRET` | 签发会话记录回调 token 的密钥，至少 32 个字符，必填 | 无 |
| `SANDBOX_CALLBACK_BASE_URL` | 沙箱里访问后端的地址 | http://host.docker.internal:端口 |
| `SANDBOX_NETWORK` | 容器化部署时，把沙箱容器加入这个 Docker 网络（部署清单里设为 `vcode-net`） | 空 |
| `GITHUB_CLIENT_ID` | GitHub OAuth App 的 Client ID；与 Secret 同时填写才启用登录 | 空（用本地占位用户） |
| `GITHUB_CLIENT_SECRET` | GitHub OAuth App 的 Client Secret，绝不提交 | 空 |
| `APP_BASE_URL` | 站点对外根地址，用来拼 OAuth 回调；不填按请求 Host 推导 | 按请求推导 |

模型网关的选型和接入方式见 [docs/model-gateway-research.md](docs/model-gateway-research.md)。

**前端**（仅开发时使用）

| 变量 | 说明 | 默认值 |
|---|---|---|
| `API_PROXY_TARGET` | 开发代理把 `/api` 请求转发到哪里 | http://localhost:4000 |
| `VITE_API_BASE_URL` | 接口地址前缀。前后端不同源部署时填后端地址；走代理或同源时留空 | 空 |

容器化部署时网页和接口同源（nginx 转发 `/api`），所以 `VITE_API_BASE_URL` 留空。实时预览同样走同源 `/preview/{projectId}/`：nginx 转给后端，后端按容器 IP 反代到沙箱的 3000 端口，不需要额外端口或域名。部署用的数据库、模型网关、GitHub OAuth 凭据等写在 `deploy/.env`（模板见 `deploy/.env.example`，绝不提交）。

## 路线图

- [x] 1. 后端骨架：Express、配置校验、健康检查、测试
- [x] 2. 数据库：PostgreSQL + drizzle，建立核心表
- [x] 3. 前端骨架：前后端联通
- [x] 4. 沙箱：用 Docker 创建容器并执行命令
- [x] 5. runner：在沙箱里运行 AI Agent
- [x] 6. 对话链路：流式输出到前端，消息落库
  - [x] 6a. 后端：接口与原项目对齐、SSE 流式聊天、消息增量落库、AI 会话记录存数据库（沙箱销毁后仍能续接）
  - [x] 6b. 前端：首页、项目列表与聊天页，接入 Vercel AI SDK `useChat`（流式输出、停止、新对话与历史切换、刷新后历史还在）
  - [x] 6c. 前端：思考折叠块与计时、整轮耗时、Bash / 文件变更 / 浏览 / Todo 工具卡片
- [x] 7. 平台部署：两个镜像 + nginx + docker compose，一条命令起栈；启动时执行迁移、健康检查与自动重启、当时的临时密码门（第 9 步已移除）、数据库备份脚本（选型与成本调研见 [docs/deploy-research.md](docs/deploy-research.md)，操作说明见 [第 7 步学习文档](docs/learn/07-platform-deploy.md)）
- [x] 8. 断线续传、取消、版本快照与恢复：刷新后后台继续跑并轮询补齐、取消只走一个入口、每轮正常结束生成 `versions` 存档并可覆盖恢复（原理与操作见 [第 8 步学习文档](docs/learn/08-resume-cancel-version.md)）
- [x] 9. 登录（GitHub OAuth）：授权码换 token、本地建用户、数据库会话与 httpOnly cookie、登录页与路由守卫、退出登录（原理与操作见 [第 9 步学习文档](docs/learn/09-github-login.md)）
- [x] 10a. 文件编辑：右侧工作区文件树、Monaco 在线查看与保存、路径与大小防护、AI 运行冲突 423、聊天区/文件树/编辑器三块宽度可拖拽调节（原理与操作见 [第 10a 步学习文档](docs/learn/10a-workspace-files.md)）
- [x] 10b. 实时预览：`.vcode.json` 启动清单、平台自动后台启动 dev server、同源路径反代 `/preview/{projectId}/`、iframe 与状态轮询；没有 `package.json` 的纯 HTML 项目由内置静态文件服务兜底（原理与操作见 [第 10b 步学习文档](docs/learn/10b-live-preview.md)；首版不代理 HMR 的 WebSocket，改完代码点刷新）
- [x] 11a. 版本管理（后端）：每轮存档自动计算逐文件改动清单、版本列表与差异接口、真实沙箱验证恢复到旧版且不清空工作区（原理与操作见 [第 11a 步学习文档](docs/learn/11a-version-diff.md)）
- [x] 11b. 版本管理（前端）：右侧「版本」tab 列出所有存档并二次确认恢复、Monaco 左右对照逐文件差异、存档卡片「查看改动」自动跳转到对应版本、恢复后统一刷新文件树与预览（原理与操作见 [第 11b 步学习文档](docs/learn/11b-version-history.md)；一次只对照一个文件，默认与上一版比）
- [x] 12a. 静态网站发布（后端）：沙箱内构建、数据库逐文件存产物、同源地址 `/deploy/{hash}/` 公开访问、SPA 回退、部署历史/重新部署/下线、真实 Vite 项目在 Docker 沙箱里跑通（原理与操作见 [第 12a 步学习文档](docs/learn/12a-static-deploy.md)）
- [x] 12b. 静态网站发布（前端）：右侧「发布」tab 一键发布与 2 秒进度轮询、站点地址新窗口打开、部署历史、重新发布与二次确认下线（原理与操作见 [第 12b 步学习文档](docs/learn/12b-deploy-panel.md)；不展示构建日志，站点公开可访问）
- [x] 13a. MCP/Skill 用户级安装（后端）：用户级安装与归属校验、内置目录与命令白名单、本轮勾选随 stdin 进沙箱、runner 写 SKILL.md 并注入 MCP 配置，真实沙箱里 AI 调用 `mcp__vcode-demo__ping` 返回 `PONG`、通过 `Skill` 工具加载内置手册（原理与操作见 [第 13a 步学习文档](docs/learn/13a-mcp-skill.md)；界面留到 13b，首版只支持 stdio MCP、不存密钥）
- [x] 13b. 前端工具选择器：输入框「工具」按钮 + 一个下拉里「技能 / 连接器」两页（搜索、点选即安装并勾选、移除、自定义 stdio 连接器只属于连接器页）、已选数量角标、请求体带两个 id 数组（原理与操作见 [第 13b 步学习文档](docs/learn/13b-toolbox.md)；不做大弹窗、市场分类与密钥界面）
- [x] 14. 用量统计：直接聚合 `conversations` 现有 token 字段（不建新表、不算钱），项目列表页「用量概览」卡片 + 明细弹窗（按项目分组、最近 20 轮），`GET /api/usage/summary?days=`（原理与操作见 [第 14 步学习文档](docs/learn/14-usage.md)）
- [x] 15. Git 导入：首页输入框下方的「从 Git 导入」入口（提交后跳「全部项目」看进度、导入成功后自动打开项目页）、迁移 0008 任务表、202 + 后台 clone + 列表状态轮询、导入中不可进入、失败保留项目并显示原因、真实 Docker 沙箱验证（原理与操作见 [第 15 步学习文档](docs/learn/15-git-import.md)；首版只支持公开 GitHub 仓库、零凭证）
- [ ] 之后：推送、协作者权限、OpenSandbox、容器部署、第二 AgentRuntime

## 学习文档

本项目按步骤开发，每一步涉及的知识点都整理在 [`docs/learn/`](docs/learn/README.md)，面向初学者，可以对照代码阅读。
