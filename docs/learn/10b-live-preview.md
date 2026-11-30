# 第 10b 步：实时预览

**这一步的目标**：AI 写出来的网页能在右侧直接看到，不用自己把代码下载下来、装依赖、起服务。

> 打个比方：10a 给沙箱开了「窗」（能看文件）和「手套」（能改文件）；10b 在窗上装了一块「小电视」——沙箱里跑起来的网站，画面直接送到浏览器右侧。

**怎么体验**：

1. 让 AI 生成一个 Vite 项目，一轮结束后平台自动拉起开发服务器；
2. 右侧点「预览」tab，iframe 里出现页面；
3. 改文件保存、或点「刷新预览」，页面重新加载；
4. 服务没起来时点「启动预览」；启动失败会显示原因，日志在沙箱 `/tmp/vcode/preview.log`。

---

## 1. 源码是怎么做的

- **启动清单**：项目根的启动清单文件（类 TOML，自研解析器），`dev = { install, run, port(强制 3000), env, readinessPath, readinessTimeoutMs, logFile }`；命令是数组，开头只能是 npm/pnpm/node/python 等白名单二进制。定义在参考项目 `src/types/` 的清单类型与 `src/services/` 的解析服务里。
- **启动服务**：参考项目 `src/services/` 的快速启动服务把 install/run 拼成 shell，用 `nohup env K=V cmd >> 日志 2>&1 & echo $!` 后台常驻；`sandbox-port-mapping.service.ts` 的 `checkPortHealth` 在沙箱内跑 `curl --max-time 2 -s -o /dev/null -w '%{http_code}' http://localhost:3000/...`，2xx/3xx 算健康，最多探 30 秒。
- **状态与地址**：`GET /api/agent/sandbox/h5-preview/status/:sessionId` 返回 `status / url / externalUrl / port / entry / previewDecision / sandboxAlive / previewFailure*`；地址由 `sandbox-preview-url.service.ts` 的 `buildSandboxDirectUrl` 拼成 `{sandboxId}-{port}.<内网泛域名>`（k8s ingress），运行态存在 Redis。
- **前端**：`web/src/pages/Chat/components/preview/H5Preview.tsx` 用后端下发的 URL 拼 iframe src，配合 `usePreviewStore`、系统事件和手动重试（重试会发一条 `service-start` 聊天让 AI 重启服务）。

**不能照搬**：内网泛域名 / ingress、Redis 运行态、`service-start` 伪装聊天、复杂的 `preview-runtime-orchestrator` 决策机、自研 TOML 解析；`build-preview/*` 是「把构建产物发布成静态网站」（M4），不是实时预览。

## 2. 我们怎么做（用户拍板的方案 A）

| 环节 | v-code |
|---|---|
| 清单 | `.vcode.json`（JSON，好校验）；没有就按 `package.json` 的 `dev` 脚本推断 |
| 启动 | 平台自己后台拉起 dev server，不依赖 AI 在聊天里输命令 |
| 地址 | **同源路径反代** `/preview/{projectId}/` → nginx / Vite 代理 → server → 容器 IP:3000；只开 8080，URL 一律后端下发 |
| 状态 | 进程内存 Map（`stopped/starting/running/error`），不引 Redis；服务重启后靠探活重新判断 |
| 刷新 | 一轮结束、文件保存后重新加载 iframe；另有手动刷新、新窗口打开 |

### 2.1 为什么 Vite 必须带 `--base`

iframe 的地址是 `/preview/{projectId}/`，而 Vite 默认生成的脚本路径是 `/@vite/client`、`/src/main.tsx` 这种**以 `/` 开头**的绝对路径。浏览器会去平台前端找它们，结果 404、页面白屏。

默认推断命令因此是：

```text
npm run dev -- --host 0.0.0.0 --port 3000 --base /preview/{projectId}/
```

加了 `--base`，Vite 生成的资源 URL 都带上前缀；反代时把 `/preview/{projectId}` 去掉再转发给容器，链路就闭合了。非 Vite 项目需要在 `.vcode.json` 里自己写 `run`，并保证资源走相对路径或配好 base。

### 2.2 只有 HTML + JS、没有 package.json 怎么办

AI 常常直接生成 `xxx.html` + `xxx.js`，这种项目没有 `dev` 脚本，照原来的推断会报「文件不存在或无法读取」。现在 `readManifest` 有第三档回退：

1. 找 `.vcode.json` → 找 `package.json` 的 `dev` 脚本 → **都没有就列工作区文件，找到 `.html` 就进入静态模式**；
2. 平台把一段只用 Node 内置模块的静态文件服务写到 `/tmp/vcode/static-server.js`（不污染用户工作区，通过 `exec` 的 stdin 写入），再 `node 这个脚本` 后台启动；
3. 服务把 `/` 指向找到的 HTML（`index.html` 优先，否则第一个 `.html`），按扩展名返回文件，并挡住 `..` 路径穿越；
4. 返回 HTML 时**先**把以 `/` 开头的 `src` / `href` 补上预览前缀，**再**注入 `<base href="/preview/{projectId}/">`，让相对路径也能落回反代。

顺序不能反：先注入 `<base>` 的话，它自己的 `href="/preview/.../"` 会被绝对路径替换规则再改写一次，变成重复前缀（真实沙箱验证时抓到并修好了）。

### 2.3 后端文件逐个看

- `server/src/preview/manifest.ts`：`.vcode.json` 的 zod 结构、命令白名单与 `quoteArg` 转义、按 `package.json` 推断默认命令。
- `server/src/preview/service.ts`：状态 Map、并发去重、`startPreview / stopPreview / getPreviewStatus / peekPreviewState`。启动分两步：先单独 `mkdir -p /tmp/vcode`，再 `nohup setsid env ... & echo $! > preview.pid`；之后最多 15 次、每次 1 秒探活。
- `server/src/routes/preview.ts`：三个状态接口 + 同源反代。反代用 Node 内置 `http.request` 把请求转发到容器 IP，响应头/体原样管道回去；`/preview` 不走 `/api`，所以 `app.ts` 单独给它挂了同一套会话中间件。
- `server/src/sandbox/types.ts` / `docker.ts`：新增 `inspectAddress(projectId)`，从 `docker inspect` 里取容器 IP（部署栈优先取 `vcode-net` 的 IP）。
- `web/src/pages/Chat/components/workspace/PreviewPanel.tsx`：状态、启动按钮、2 秒轮询（仅 `starting`）、iframe、刷新/新窗口、错误提示。
- `web/src/services/api/previewAPI.ts`、`types.ts`：三个接口与 `PreviewState`。
- `web/vite.config.ts` / `deploy/nginx/default.conf`：把 `/preview` 也转给后端；nginx 的 `location ^~ /preview/` 必须放在静态资源正则**之前**。

### 2.4 生成侧：让 AI 按模板产出可预览的项目

平台兜底只是安全网，主线仍是「项目自己说明怎么启动」，与参考项目的启动清单 + 系统提示词规则一致。`runner/src/project-rules.ts` 把一段规则通过 SDK 的 `systemPrompt: { type: 'preset', preset: 'claude_code', append: ... }` **追加**到默认系统提示词后面（不覆盖）：

1. 纯静态网页：入口固定 `/workspace/index.html`，资源用相对路径，不要 `/` 开头的绝对路径，也不要生成需要构建才能运行的框架；
2. 有 dev server 的项目：项目根写 `.vcode.json`，给出固定 JSON 模板（`install` / `run` / `port` / `env` / `readinessPath`），命令是数组且首项在白名单里，禁止 shell 元字符；
3. Vite 的 `run` 末尾加 `"--base","/preview/__PROJECT_ID__/"`，`__PROJECT_ID__` 由平台在 `readManifest` 里替换成真实项目 ID（LLM 不需要知道 ID）；
4. 服务监听 `0.0.0.0:3000`。

平台侧相应收窄：静态回退**优先 `index.html`**，找不到才用第一个 `.html`（兼容存量项目）；清单优先 / package.json 推断 / 静态服务三档仍保留，因为模型可能忘写清单、历史项目也没有清单。改了 runner 必须 `pnpm sandbox:build` 重建沙箱镜像，且**已有容器仍用旧镜像**，新建项目才会吃到新规则。

## 3. 接口

| 方法 | 路径 | 作用 |
|---|---|---|
| GET | `/api/preview/:sessionId` | 状态、URL、端口、入口、错误；`running` 时顺带探活一次 |
| POST | `/api/preview/:sessionId/start` | 幂等启动；`?force=1` 强制重启 |
| POST | `/api/preview/:sessionId/stop` | 停掉 dev server |
| ALL | `/preview/:projectId/*` | 同源反代到沙箱 dev server；未启动 503、沙箱不可达 502、没登录 401 |

## 4. 踩过的坑

1. **真实沙箱验证抓到**：写成 `mkdir -p /tmp/vcode && nohup ... & echo $! > preview.pid` 时，`&&` 与 `&` 的优先级会把 `mkdir` 一起塞进后台，前台 `echo` 先跑，报 `preview.pid: No such file or directory`。改成先单独执行一次建目录的命令。
2. 启动命令里必须再套一层 `setsid`：第 4 步的 `exec` 用的是 `setsid -w bash -lc ...`，`-w` 会等整个进程组结束；不脱离的话 HTTP 请求会一直挂着。
3. Vite 的 `--base`，否则 iframe 白屏（见 2.1）。
4. nginx 的 `/preview/` location 要在 `~* \.(js|css|...)` 之前，否则 Vite 的 `@vite/client` 被当成平台静态文件返回 404。
5. 预览路径不带 `/api`，必须单独挂鉴权中间件，否则未登录也能看到别人项目的页面。
6. 给 `SandboxProvider` 加方法后，`test/helpers.ts`、`run-agent.test.ts`、`version.test.ts` 里的假沙箱都要补齐，TypeScript 才会通过。

## 5. 怎么验证

```bash
cd server && ./node_modules/.bin/vitest run test/preview.test.ts   # 清单、状态、反代 5 个测试
cd web && ./node_modules/.bin/vitest run src/pages/Chat/components/workspace/PreviewPanel.test.tsx
```

真实 Docker 沙箱：写一个 `.vcode.json`（`run: ["node","server.js"]`）和一个最小 Node HTTP 服务，`startPreview` 返回 `running`；`inspectAddress` 拿到容器 IP 后直接请求 `http://<IP>:3000/` 返回 `200 hello preview`；`stopPreview` 后状态回到 `stopped`。

浏览器里：让 AI 生成 Vite 项目 → 一轮结束后右侧「预览」tab 出现页面 → 改文件保存或点刷新 → 内容更新。

## 6. 已知限制与后续

- **不代理 HMR 的 WebSocket**：`Upgrade` 请求直接返回 404，浏览器控制台可能有 Vite 重连报错；页面本身正常，改完代码点刷新即可（后续可在 `http.Server` 的 `upgrade` 事件上补代理）。
- 状态存内存，后端重启后显示为 `stopped`，需要重新点启动；端口固定 3000，一个项目一个服务。
- 纯静态项目优先以 `index.html` 为入口，找不到才退回工作区里第一个 `.html`（兼容存量项目）；HTML 里的资源建议用相对路径，以 `/` 开头的绝对路径会被自动补上预览前缀。生成侧规则只对新项目、且使用新沙箱镜像的容器生效。
- 非 Vite 框架需要自己写 `.vcode.json`；`run` 只接受白名单二进制开头的命令数组。
- 依赖安装加了 `timeout 120s`；停止服务是「尽力 kill PID 与进程组」，极端情况下可能残留进程（容器删除后自然消失）。
- 之后是版本管理（M3）、静态网站发布（M4）、MCP/Skill、OpenSandbox 等。

## 小结

- 预览 = 「启动清单 + 后台 dev server + 健康检查 + 同源反代 + iframe」五件事；
- 同源路径反代最关键的细节是 Vite 的 `--base` 和去掉前缀再转发；
- 所有链路都只开平台的 8080 端口，不需要域名、证书或额外端口映射。
