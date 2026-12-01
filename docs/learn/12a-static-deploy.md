# 第 12a 步：静态网站发布（后端）

**这一步的目标**：把 AI 在沙箱里写好的项目构建成静态网站，发布成一个别人也能打开的地址；支持重新部署和下线。这一篇只讲后端，浏览器里的「发布」面板属于 12b。

> 打个比方：第 10b 步的「预览」是在自己工位上开着一台显示器，只有本人能看，而且画面跟着文件实时变。发布则是把项目打包放进展柜：拍一份快照、贴上门牌号，别人凭地址来看，之后你再改代码，展柜里的东西不会自动变，除非重新发布一次。

---

## 1. 源码是怎么做的

参考项目的 `build-preview/` 目录里其实装了**两条链路**，先分清才不会照错：

| | COS 静态站点（本步要对齐的） | K8s 容器发布（M6，本步不做） |
|---|---|---|
| 触发 | `POST /api/build-preview/deploy` 且 `useSandbox=false` | `useSandbox=true` / Agent 部署流程 |
| 构建地点 | 平台本机 `${ULTRON_DEPLOY_WORK_DIR}/ultron-deploy-work/{deploymentId}`，`npm install` + `npm run build` | 沙箱内 `docker build` + `kubectl apply` |
| 产物 | 逐文件上传对象存储 `_deploy/{deploymentId}/...` | 镜像推 registry，`cos_url` 存 Pod 地址 |
| 访问 | `{name}.{DEPLOY_DOMAIN}` 按 Host 反查数据库再取文件 | 代理转发到 Pod |

- **接口**（`src/api/routes/build-preview.routes.ts`）：一键部署 `POST /deploy`、状态 `GET /deployment/status/:id`、SSE 日志 `GET /deployment/stream/:id`、历史 `GET /record/:recordId/history`、下线 `POST /deployment/:id/offline`，以及静态文件 catch-all `GET /:hash`、`GET /:hash/:file(*)`（必须放最后）。
- **构建探测**（`src/services/build-preview/deploy-executor.ts`）：先看 `package.json` 有没有 `build` / `build:prod` 脚本，再推断产物目录（`dist` / `out` / `.next` / `build`），构建完如果目录不存在还会去猜实际目录；`isStaticSite()` 判断不需要构建的纯 HTML 项目。
- **记录表**（`src/database/schema/deployment-records.ts`）：`deployment_records` 主键 `deploymentId`，状态是一个八值枚举，还有 `deployUrl` / `cosUrl` / `cosPath` / `hash`（= sha256(deploymentId)）/ `screenshotUrl` / `deploymentMetadata` / `completedAt` / `error`。下线是**把 hash 清空**、清代理缓存，历史记录不删。
- **静态文件服务**（`deploy-static.service.ts`）：按 hash 找到 deploymentId → 优先对象存储、失败回退本地目录 → HTML 补部署前缀 → SPA fallback 回 `index.html`。
- **前端**（`web/src/pages/Chat/components/deploy/DeployTabPanel.tsx`，1551 行）：工作区 deploy tab，含域名输入/绑定/解绑、部署记录、SSE 进度与日志、下线确认；另有「Agent 部署」主路径（聊天里发 `deploy-preflight` 指令，后端调部署接口）。

**易混**：实时预览（第 10b 步的 `/preview/{projectId}/`）不产生部署记录、不上传产物；这两条链路只是共用域名/历史/下线接口。本步不做容器部署、自定义域名、截图、生产环境变量、Agent 部署流程。

---

## 2. 计划要求与当前条件

`docs/plan.md` 的 M4 写的是「沙箱内构建 → 上传 S3 `deploy/{deploymentId}/` → server 按 Host `{name}.{DEPLOY_DOMAIN}` 反代 → 部署历史/重新部署/下线」。但 v-code 目前**没有域名和泛解析 DNS，也没有对象存储**（用户 2026-11 明确说过域名还没申请），所以拍板后的方案做了两处贴合现状的调整：

1. **访问地址**：改用同源路径 `/deploy/{hash}/`，nginx / Vite 转发到后端，和 10b 预览同一套思路。这样本地 `5173` 和部署栈 `8080` 都能直接访问，不需要证书和 DNS；将来有域名再换成子域名。静态站点是给别人看的，所以 `/deploy/` **不挂会话鉴权**（`/preview/` 挂了，因为预览只给项目本人看）。
2. **产物存储**：不引 MinIO / S3，改成数据库逐文件存。零新依赖、容器重启不丢、静态服务按路径查一行就能返回；代价是库会变大，用 20MB 总量 + 单文件 10MB + 2000 文件数三道上限卡住。

另外两处按方案定下：**在沙箱内构建**（按计划，不把用户代码搬出隔离环境；源码那条静态链路反而是在平台本机拼目录），以及**项目级固定地址**（重新部署生成新记录，但地址不变、指向最新成功的那条），正好对上计划里「访问内容随之更新」的验证目标。

---

## 3. 逐个文件看这次改了什么

### 3.1 `server/src/db/schema.ts` 与迁移 `0006`

新增两张表：

| 表 | 作用 |
|---|---|
| `deployments` | 一次发布一条记录：`hash`（按 projectId 派生的 12 位短码）、`url`、`status`（building / success / failed / offline）、`fileCount` / `totalSize`、构建命令与产物目录、错误原因、完成时间 |
| `deployment_files` | 一条记录一行一个产物文件：`path`、base64 的 `content`（二进制也原样保留）、`mime`、`size`，外键级联删除 |

迁移由 `drizzle-kit generate` 生成 `server/drizzle/0006_lame_corsair.sql`。**0000～0005 已经推送，不能改，只能追加**；本地 dev 库和测试库都要跑迁移，否则新表不存在会报 `relation "deployments" does not exist`。

### 3.2 `server/src/deploy/archive.ts`（新文件）

构建产物用 `tar -czf - | base64 -w0` 从沙箱回传，平台用 `zlib.gunzipSync` + 手写 tar 解析解包。和 11a 的 `readArchive` 不同，这里**必须原样保留二进制 Buffer**（图片、字体、wasm），不能按文本解码，所以单独写了一个解析器：

- 支持 ustar `prefix` 和 GNU longname（类型 `L`），跳过目录 `5` 与 pax 扩展头 `x/g`；
- `safeDeployPath()` 去掉 `./` 前缀，拒绝绝对路径、`..` 穿越和空路径；
- gzip 魔数校验 + 四道上限（压缩 20MB / 解压 20MB / 单文件 10MB / 2000 个文件）；
- `mimeFromPath()` 按扩展名给 Content-Type。

### 3.3 `server/src/deploy/build-plan.ts`（新文件）与 `preview/manifest.ts`

`.vcode.json` 加了可选字段 `build`（命令数组）和 `outputDir`（默认 `dist`）。`readBuildPlan()` 三档推断：

1. 清单里写了 `build` → 完全按清单（产物目录走 `normalizeWorkspacePath` 校验，拒绝 `..` 与 shell 元字符）；
2. 否则 `package.json` 有 `build` / `build:prod` 脚本 → 用 `npm run build`，从脚本和依赖推断产物目录（`dist` / `.next` / `--outDir`），并判断是不是 Vite；
3. 都没有 → **免构建静态模式**：工作区里有 `index.html`（或任意 HTML）就直接把静态文件原样发布，跳过依赖目录、日志和项目配置；连 HTML 都没有则报 400 并提示写清单。

**这里有个安全细节**：清单文件「不存在」才降级；「存在但写错」（比如 `outputDir: "../etc"`）必须直接报错，不能像预览那样静默忽略——否则用户以为按清单发了，实际悄悄走了另一条推断。测试里专门覆盖了这一点。

生成侧规则（`server/runner/src/project-rules.ts`）也补了一句：需要构建的框架项目请在清单里写 `build` 和 `outputDir`，纯静态网页保持相对路径即可。改完后 `pnpm sandbox:build` 重建了镜像；**已有的沙箱容器仍用旧镜像，新建项目才吃到新规则**。

### 3.4 `server/src/deploy/service.ts`（新文件）

- `deployHash(projectId)`：sha256 取前 12 位，项目级稳定；`deployUrl()` 得到 `/deploy/{hash}/`。
- `startDeploy()`：`assertProjectIdle`（项目里有一轮在跑时 423）→ 读构建计划 → 插入 `building` 记录 → **立刻返回** deploymentId，构建在后台跑，前端轮询状态（沿用 `PreviewPanel` 的 2 秒轮询思路，不做源码的 SSE 日志流）。
- `runBuild()`：在沙箱里跑 `{ install && build ; } 1>&2 && cd 产物目录 && find | tar | base64`。**安装和构建的日志必须重定向到 stderr**——这是真实 Docker 验证抓到的坑：npm 的输出和产物 base64 混在同一个 stdout，解包会拿到 npm 日志而不是 gzip 归档。Vite 项目额外传 `-- --base /deploy/{hash}/`，让生成的 `/assets/xxx.js` 带上站点前缀。
- 成功后在一个事务里写 `deployment_files`、把记录改成 `success`；失败写 `failed` + 错误摘要（含构建日志尾部），**不会动沙箱里的源文件**。
- `offlineDeployment()`：把该项目所有 `success` 记录标 `offline`，历史保留、产物不删，站点随即 404；重新发布生成新 `success`，地址不变。
- `recoverStaleDeployments()`：服务启动时把遗留的 `building` 记录标失败，避免前端永远轮询（对应第 8 步的 `recoverStaleRuns`）。
- **并发去重**：`inFlight` Map 在第一次**同步调用**时就占位。写成「先 `await` 再 `set`」会让两个并发请求都穿过读清单/插入各建一条记录，测试「同一项目并发发布只起一个构建」抓到了这个 bug。

### 3.5 `server/src/routes/deploy.ts`（新文件）

四个走 `/api` 的鉴权接口：`POST /api/deploy/:sessionId`（发布，202）、`GET /api/deploy/:sessionId`（历史 + 当前站点地址 + 生效记录）、`GET /api/deploy/:sessionId/status/:deploymentId`（轮询）、`POST /api/deploy/:sessionId/:deploymentId/offline`（下线）。全部先 `findOwnProject()` 确认项目归属；下线别人的记录返回 404。

### 3.6 `server/src/routes/deploy-static.ts`（新文件）

**不带鉴权**的 `GET /deploy/:hash/*`（`app.ts` 挂在 `/api` 鉴权之外）：

- 按 hash 找该项目最新的 `success` 记录 → 按路径查 `deployment_files` → 返回 Buffer + MIME；
- HTML 先改写以 `/` 开头的 `src`/`href` 加站点前缀，再注入 `<base>`。**顺序不能反**（10b 真实沙箱抓到过：先注入 base 会把它自己再改写一次）。
- Vite 用了 `--base` 时资源路径已经带前缀，改写要**跳过**这些路径，否则会拼成 `/deploy/x/deploy/x/assets/...`；
- SPA fallback：浏览器导航（`Accept` 含 `text/html`）找不到文件时回 `index.html`，静态资源缺失仍然 404；
- 路径穿越返回 400；支持 HEAD。

### 3.7 `app.ts` / `index.ts` / nginx / Vite / 生成侧规则

- `app.ts` 挂 `/api/deploy`（自动带鉴权）和 `/deploy`（**不挂**鉴权）；
- `index.ts` 启动时清理遗留 `building` 记录；
- `deploy/nginx/default.conf` 加 `location ^~ /deploy/`，**必须放在静态资源正则之前**（和 `/preview/` 同一规则）；`web/vite.config.ts` 的开发代理加 `/deploy`；
- runner 生成侧规则补 `build` / `outputDir` 并重建沙箱镜像。

---

## 4. 怎么验证

- `server/test/deploy-unit.test.ts`（11 个）：解包保留二进制与 MIME、`./` 前缀 / ustar prefix / GNU longname、路径穿越与绝对路径、四类上限、三档构建计划、非法清单直接报错、站点地址稳定。
- `server/test/deploy.test.ts`（12 个）：发布后首页/资源/图片 200 且 HTML 补前缀与 base、重新部署同地址换内容、下线后 404 且历史保留、构建失败写 failed、纯 HTML 免构建、SPA 回退、无构建手段返回 400、并发只起一个构建、已带前缀路径不重复改写、站点公开而接口要鉴权、重启清理 building、下线别人记录 404。
- **真实 Docker 沙箱**（临时脚本，跑完已删）：沙箱里放一个最小 Vite 项目，`npm install` + `vite build` 真的跑起来 → 第一次发布 `success`、2 个产物文件 → 首页 200 含 `VERSION_ONE`、`<base>` 正确、无重复前缀、`/deploy/{hash}/assets/index-*.js` 200 → 改文案再发布，新记录、地址不变、内容变成 `VERSION_TWO` → 历史 2 条、生效记录是第二条 → SPA 路由 200 → 下线后首页 404。
- 全量：server **148 通过 / 1 跳过**（原 125 + 新增 23）、runner 15 通过、三端 tsc 与 server build 通过、`drizzle-kit generate` 显示没有遗漏迁移、`git diff --check` 干净；`vcode` / `vcode_test` 两库都已应用 0006；5173 代理下 `/api/deploy/...` 返回 401（到鉴权）、`/deploy/nonexistent/` 返回 404（静态路由生效）；沙箱镜像已重建。

**浏览器里的「发布」面板属于 12b**，本步后端接口已全部就绪，12b 不需要改服务端。

---

## 5. 与源码的差异（有意简化）

| 项 | 参考项目 / 计划 | v-code 12a | 理由 |
|---|---|---|---|
| 访问地址 | `{name}.{DEPLOY_DOMAIN}` 按 Host 反代 | 同源路径 `/deploy/{hash}/` | 没域名/泛解析；与 10b 预览一致 |
| 产物存储 | S3 / COS `deploy/{id}/` | 数据库逐文件 | 零新依赖、重启不丢、按路径读简单 |
| 构建地点 | 源码在平台本机；计划写沙箱内 | 沙箱内 | 按计划，不把用户代码搬出隔离环境 |
| 进度 | SSE 流式日志 | POST 立即返回 + 轮询状态 | 复用预览面板模式，少一条流 |
| 下线 | 清空 hash + 清代理缓存 / 删 K8s Service | 改 status=offline | 单机无代理缓存 |
| 二次发布 | hash 绑定单条记录 | 项目级固定地址 + 最新记录生效 | 满足「访问内容随之更新」 |
| 管理与增强 | 自定义域名、绑定解绑、截图、生产环境变量、Agent 部署流程 | 都不做 | 不在 M4 范围 |

**已知限制**：产物总量 20MB / 单文件 10MB / 2000 个文件上限；构建超时 120 秒；状态放进程内存，服务重启会把遗留 `building` 标失败；不代理 WebSocket（静态站点用不到）；站点公开可访问，任何人知道 hash 就能打开（hash 是项目 ID 的哈希，不短到可枚举但也不是密钥）。

---

## 6. 下一步

12b 前端：右侧工作区加第四个「发布」tab（注意不要和顶栏「历史」、现有「版本」重名），一个 `DeployPanel` 显示一键发布、`building` 轮询、站点地址与「新窗口打开」、部署历史、重新部署、下线二次确认；新增 `deployAPI.ts` 与类型，补组件测试与学习文档。
