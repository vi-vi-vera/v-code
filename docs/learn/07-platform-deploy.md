# 第 7 步：把网站搬到一台一直开着的电脑上

**这一步的目标**：以前网站只跑在开发的电脑上，要手动开好几个终端；现在一条命令就能把整套东西摆好，别人打开网址就能用。

> 本文尽量用大白话。用到的"盒子""清单""前台"都是打比方，括号里会给出它们真正的名字。

**怎么体验**：

```bash
cd deploy
cp .env.example .env      # 填真实配置（这个文件不提交）
./deploy.sh               # 一条命令摆好全部
```

然后浏览器打开 `http://<机器IP>:8080`，输入 `.env` 里的用户名和密码。

---

## 1. 以前和现在有什么不一样

| | 以前（开发） | 现在（部署） |
|---|---|---|
| 网页 | 开发服务器，改代码自动刷新 | 打包成静态文件，交给"前台"发给大家 |
| 后台 | 手动 `pnpm dev` | 装在盒子里，崩了自动重启 |
| 账本（数据库） | 手动 `pnpm db:up` | 装在盒子里，数据存在单独的卷里 |
| 打开方式 | 只有本机能看 | 有网址就能看 |
| 启动 | 开三个终端，敲好几条命令 | `./deploy.sh` 一条 |

**盒子（Docker 容器）**：把一个程序和它需要的东西打包在一起，搬到哪台电脑都能跑，不会和别的东西打架。

**清单（docker compose）**：一张纸，写着"要摆哪几个盒子、谁先启动、谁等谁、数据放哪"。照着它一条命令全摆好。

## 2. 三个盒子和一个隔间

```
访客的浏览器
     │  http://机器IP:8080
     ▼
┌─────────────┐   网页请求 → 直接发静态文件
│  前台 nginx  │   接口请求 /api → 转交给后台
└──────┬──────┘
       │ 内部通道 vcode-net
┌──────▼──────┐        ┌──────────────┐
│   后台 server │───────│  账本 postgres │
└──────┬──────┘        └──────────────┘
       │ 通过宿主机的 Docker 钥匙
┌──────▼──────────────────────┐
│  AI 干活的小隔间（沙箱容器） │  由后台临时创建，也接进内部通道
└─────────────────────────────┘
```

- **前台（`deploy/nginx/default.conf`）**：访客要网页就给网页，要数据就转交后台。刷新 `/code/xxx` 这类地址时也要给回首页文件，否则前端路由会 404。
- **后台（`deploy/Dockerfile.server`）**：两段式打包。第一段把 TypeScript 翻译成普通 JS，第二段只带运行时需要的东西，盒子更小。
- **账本（`postgres:16-alpine`）**：数据放在一个叫 `pgdata` 的"抽屉"（卷）里，盒子删了抽屉还在。
- **隔间（沙箱）**：AI 写代码、跑命令的地方。它**不在清单里**，而是后台在需要时通过宿主机的 Docker 现场创建。

## 3. 一键部署脚本做了什么

`deploy/deploy.sh` 按顺序做五件事：

1. 检查 `deploy/.env` 有没有填好；
2. 用 `.env` 里的用户名密码生成"大门密码文件" `.htpasswd`；
3. 在**宿主机**上构建沙箱镜像（如果还没有）；
4. `docker compose up -d --build`：按清单构建并启动三个盒子；
5. 反复访问 `/api/health`，通了就打印访问地址。

清单里还写了"谁等谁"：账本要先通过健康检查，后台才启动；后台健康了，前台才启动。这样不会出现在数据库还没好时后台连不上、反复报错的情况。

## 4. 两个容易想错的地方

### 隔间怎么"打电话"回后台

沙箱里的 runner 干完活，要把 AI 的会话记录写回账本，得能访问后台接口。开发时它走 `host.docker.internal`（宿主机）。但部署后后台也在盒子里，再绕宿主机就得把后台端口暴露出去，既麻烦又不安全。

所以这一步给沙箱加了一个"内部通道"：

- 清单里建了一条固定名字的网络 `vcode-net`；
- `SANDBOX_NETWORK=vcode-net` 让后台创建沙箱容器时把它接进这条网络；
- `SANDBOX_CALLBACK_BASE_URL=http://server:4000` 让沙箱直接用服务名找到后台。

对应代码只改了三处：`server/src/config/env.ts` 加变量、`server/src/index.ts` 传进去、`server/src/sandbox/docker.ts` 创建容器时加网络配置。不填 `SANDBOX_NETWORK` 时行为和以前完全一样，本地开发不受影响。

### 沙箱镜像为什么必须在宿主机上构建

后台盒子虽然能"遥控"宿主机的 Docker，但它**里面**没有 Docker 的服务。沙箱容器是宿主机创建的兄弟容器，所以镜像 `v-code-sandbox:dev` 必须存在于宿主机上。`deploy.sh` 第 3 步就是干这个。

runner 代码改了以后，要跑 `./deploy.sh --rebuild-sandbox` 重建镜像。

## 5. 大门密码

登录功能要到第 9 步才做。现在网站如果直接放上网，任何人都能用你的模型额度、删你的项目。所以前台加了一层简单密码（`auth_basic`）：

- 用户名和密码写在 `deploy/.env`，脚本生成 `.htpasswd`；
- 这两个文件都在 `.gitignore` 里，不进仓库，也不进镜像；
- 密码文件只存哈希，不存明文；脚本用 `chmod 644` 让容器里的 nginx 用户读得到，同时把 `.env` 收紧到 `600`。

验过：不带密码访问返回 401，带密码正常。以后做了正式登录，把这两行配置删掉即可。

## 6. 账本：建表、备份、恢复

- **建表**：后台盒子的启动命令是 `node dist/migrate.js && node dist/index.js`，先按 `drizzle/` 里的 SQL 把表结构更新到最新，再启动服务。首次部署和以后升级都不用手动敲建表命令。为了能编译进 `dist`，把迁移入口放到了 `server/src/migrate.ts`，本地的 `server/scripts/migrate.ts` 只留一行引用。
- **备份**：`./deploy/backup.sh` 会把账本导成压缩文件放在 `deploy/backups/`，只保留最近 7 天。
- **恢复**（把 `<备份文件>` 换成实际文件名）：

```bash
cd deploy
gunzip -c backups/<备份文件>.sql.gz | docker compose exec -T postgres psql -U vcode -d vcode
```

真实验证过：备份文件 23KB，导入一个空库后 6 张表都在。

## 7. 涉及的文件

| 文件 | 作用 |
|---|---|
| `deploy/Dockerfile.server` | 后台镜像（两段式打包） |
| `deploy/Dockerfile.web` | 网页镜像（构建静态文件 → nginx） |
| `deploy/nginx/default.conf` | 前台：发网页、转发 `/api`、密码门、SPA 回退 |
| `deploy/docker-compose.yml` | 清单：三个盒子、卷、网络、健康检查、重启策略 |
| `deploy/.env.example` | 配置模板（真实值写进不提交的 `.env`） |
| `deploy/deploy.sh` | 一键部署 |
| `deploy/backup.sh` | 备份账本 |
| `.dockerignore` | 白名单：只让打包必需的文件进镜像，`.env` 一律挡在外面 |
| `.gitignore` | 排除 `deploy/.env`、`.htpasswd`、`backups/` |
| `server/src/migrate.ts` | 可编译进 `dist` 的迁移入口 |
| `server/src/config/env.ts`、`index.ts`、`sandbox/docker.ts` | 沙箱加入内部网络 |

## 8. 和源码的差异

| 源码 | v-code | 原因 |
|---|---|---|
| nginx 托管前端 + SPA 回退 | 照搬（去掉了源码里内部域名和 `/code` 专用规则） | 脱敏；v-code 的路由更简单 |
| CI 推镜像后更新 K8s 工作负载 | 一台机器上的 `docker compose` | 方案 A，个人项目先跑通 |
| 后端镜像内置 chromium / 直接用 bun 跑 TS | 两段式：编译成 JS + 只装运行时依赖 | 镜像更小、职责清楚 |
| 启动时 `initDatabase()` / `prisma migrate deploy` | `node dist/migrate.js` 先跑 drizzle 迁移 | 同一思路，用本项目已有的迁移 |
| 沙箱走 OpenSandbox / K8s | 本地 Docker + 加入 compose 网络 | 方案 A；接口 `SandboxProvider` 保持不变，将来可替换 |

## 9. 踩过的坑

| 坑 | 现象 | 处理 |
|---|---|---|
| 镜像里 corepack 拉到 pnpm 12 | `ERR_PNPM_IGNORED_BUILDS`，`pnpm install` 直接失败 | 两个 Dockerfile 都固定 `pnpm@10.33.2`，和本机、runner 一致 |
| `.htpasswd` 权限 600 | nginx 返回 500：`open() ... Permission denied` | 生成后 `chmod 644`（文件里只有哈希，且不进仓库） |
| SSE 被 nginx 缓冲 | 回复不逐字出现，而是一大段一起到 | `/api` 转发里加 `proxy_buffering off` |
| `docker compose down` 删不掉网络 | 沙箱容器还连着 `vcode-net` | 先删沙箱容器（或调 `DELETE /api/sessions/:id`），再 down |
| 前端白屏难排查 | 缺失的 js/css 被回退成 index.html | 静态文件单独匹配 `try_files $uri =404` |
| 本地开发端口被占 | 部署还要停 dev 服务 | 后台不映射宿主机端口，只由前台对外开 8080 |

## 10. 常用命令

```bash
cd deploy
./deploy.sh                     # 首次部署 / 更新代码后重新构建
./deploy.sh --rebuild-sandbox   # runner 改动后重建沙箱镜像
./backup.sh                     # 备份账本
docker compose ps               # 看三个盒子的状态
docker compose logs -f server   # 看后台日志
docker compose restart server   # 只重启后台
docker compose down             # 停掉（数据还在卷里；先删沙箱容器）
```

## 11. 验收清单（本次都实测过）

1. `docker compose config` 通过，三个容器起来且账本、后台健康检查为 healthy；
2. `/`、`/projects`、`/code/xxx` 都返回首页，`/api/health` 返回 `{"status":"ok","db":"ok"}`；不带密码返回 401；
3. 真实模型一轮对话（思考 + Write 工具 + 正文）成功，沙箱容器在 `vcode-net` 里，会话记录写进账本，文件真的建出来了；
4. `docker compose down && up -d` 后对话还在；
5. 备份文件能恢复到空库（6 张表）；
6. server 75 个、web 24 个测试通过；两端类型检查和构建通过；敏感信息扫描干净。

## 12. 动手练习

1. 把 `.env` 里的 `WEB_PORT` 改成 8081，重新部署，看看访问地址怎么变；
2. 故意把 `DATABASE_URL` 里的主机名写成 `localhost`，观察后台健康检查为什么一直不通过；
3. 在 nginx 配置里去掉 `proxy_buffering off`，再发一条消息，观察流式输出有什么变化；
4. 想一想：以后做了正式登录，哪些文件需要改？

## 小结

这一步没动业务逻辑，只是给项目加了一层"搬家用的包装"：三个盒子、一张清单、一个前台、一条内部通道、一个大门密码和一份备份办法。最难的地方不是打包，而是让**由后台现场创建的沙箱容器**也能找到后台——用固定名字的 compose 网络解决了，所以对外只开一个 8080 端口。下一步是第 8 步：断线续传、取消与版本快照。

> **后续变化（第 9 步）**：临时密码门（Basic Auth + `.htpasswd`）已被 GitHub 登录取代：`deploy/nginx/default.conf` 删掉 `auth_basic`，`deploy.sh` 不再生成密码文件，`deploy/docker-compose.yml` 不再挂载 `.htpasswd`，`deploy/.env.example` 里的 `WEB_USER/WEB_PASSWORD` 换成 `GITHUB_CLIENT_ID/SECRET`。另外 nginx 的 `proxy_set_header Host` 从 `$host` 改成 `$http_host`——`$host` 不含端口，后端按 Host 拼 OAuth 回调地址时会丢掉 `:8080`。详见 [第 9 步](09-github-login.md)。
