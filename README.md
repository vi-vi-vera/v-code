# v-code

一个可以自己部署的 AI 编码平台：在网页上用对话描述需求，AI Agent 在隔离的沙箱里写代码、运行项目，你可以实时预览效果、回退版本，并一键发布成网站。

> 项目处于早期开发阶段，目前完成了后端骨架、数据库和前端骨架。进度见下方[路线图](#路线图)。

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
                           (数据)     (断线续传)  (版本快照、部署产物)
```

- **web**：用户看到的页面，负责聊天、预览、文件、版本、部署等界面
- **server**：平台后端，负责账号、项目、对话记录，并管理沙箱
- **runner**：运行在沙箱里的 AI Agent 进程（代码在 `server/runner/`）。它只通过标准输入输出和后端通信，拿不到平台的密钥和数据库

## 技术栈

| 部分 | 选型 |
|---|---|
| 前端 | React 19、Vite、react-router 7、zustand、Tailwind CSS 4、shadcn/ui、Vercel AI SDK、Monaco |
| 后端 | Node.js 22、TypeScript、Express 5、zod、drizzle ORM |
| AI | Claude Agent SDK（通过中立接口封装，后续可接入其他运行时） |
| 存储 | PostgreSQL、Redis、S3 兼容存储（本地用 MinIO） |
| 沙箱 | 本地 Docker（后续支持 OpenSandbox） |
| 测试 | Vitest、Supertest |

## 目录结构

```
v-code/
├── server/              后端
│   ├── src/
│   │   ├── index.ts     启动入口
│   │   ├── app.ts       组装中间件和路由
│   │   ├── config/      环境变量读取与校验
│   │   ├── db/          表结构定义、数据库连接、迁移执行
│   │   └── routes/      接口
│   ├── drizzle/         自动生成的数据库迁移 SQL
│   ├── scripts/         辅助脚本（启动本地数据库、执行迁移）
│   └── test/            自动化测试
├── web/                 前端（待开发）
└── docs/
    └── learn/           每一步开发涉及的知识点
```

## 快速开始

需要 Node.js 22 及以上版本、pnpm 和 Docker。

```bash
cd server
cp .env.example .env     # 复制配置模板，按需修改
pnpm install             # 安装依赖
pnpm db:up               # 用 Docker 启动本地 PostgreSQL（端口 5433）
pnpm db:migrate          # 建表
pnpm dev                 # 启动开发服务，改代码后自动重启
```

另开一个终端验证：

```bash
curl http://localhost:4000/api/health
# {"status":"ok","db":"ok"}
```

其他命令：

```bash
pnpm test                       # 运行测试（需要先 pnpm db:up）
pnpm typecheck                  # 类型检查
pnpm db:generate --name xxx     # 修改表结构后生成新的迁移
pnpm build && pnpm start        # 编译并以生产方式运行
```

## 配置

所有配置都通过环境变量传入，模板见 `server/.env.example`。

| 变量 | 说明 | 默认值 |
|---|---|---|
| `NODE_ENV` | 运行环境：development / test / production | development |
| `PORT` | 后端监听端口 | 4000 |
| `DATABASE_URL` | PostgreSQL 连接地址，必填。上线时改成线上数据库地址即可 | 无 |

## 路线图

- [x] 1. 后端骨架：Express、配置校验、健康检查、测试
- [x] 2. 数据库：PostgreSQL + drizzle，建立核心表
- [ ] 3. 前端骨架：前后端联通
- [ ] 4. 沙箱：用 Docker 创建容器并执行命令
- [ ] 5. runner：在沙箱里运行 AI Agent
- [ ] 6. 对话链路：流式输出到前端，消息落库
- [ ] 7. 平台部署：打包成 Docker 镜像，用 docker compose 部署到一台云服务器，线上使用独立的数据库、强密码和备份（选型与成本调研见 [docs/deploy-research.md](docs/deploy-research.md)）
- [ ] 8. 断线续传、取消、版本快照与恢复
- [ ] 9. 登录（GitHub OAuth）
- [ ] 之后：文件编辑与预览、版本管理、发布用户的静态网站、MCP/Skill、OpenSandbox、容器部署

## 学习文档

本项目按步骤开发，每一步涉及的知识点都整理在 [`docs/learn/`](docs/learn/README.md)，面向初学者，可以对照代码阅读。
