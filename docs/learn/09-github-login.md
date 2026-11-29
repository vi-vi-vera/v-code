# 第 9 步：GitHub 登录与会话

**这一步的目标**：给 v-code 装上真正的登录。以前所有请求都被当成同一个 `local` 占位用户；现在用 GitHub 账号证明「你是谁」，用户和会话仍然建在 v-code 自己的数据库里，退出登录能立刻把「门票」作废。

> 本文尽量用大白话。「身份证」「前台登记本」「门票」都是打比方，括号里给出真正的名字。

**怎么体验**：

1. 浏览器打开 `http://<机器IP>:8080`，会看到一张「登录 v-code」卡片；
2. 点「用 GitHub 登录」→ 跳到 github.com 授权页（密码只输给 GitHub）→ 同意后跳回项目首页；
3. 顶栏出现你的 GitHub 头像和名字；刷新页面仍然是登录状态；
4. 点退出登录 → 再访问任意接口都会返回 401，页面回到登录卡片。

---

## 1. 以前和现在有什么不一样

| | 以前 | 现在 |
|---|---|---|
| 身份 | `localUser` 中间件把所有请求当同一个 `local` 用户 | 每个 `/api` 请求都要带会话 cookie，查出真实用户 |
| 大门 | nginx 上的临时 Basic Auth 密码门 | 密码门移除，GitHub 登录成为唯一的门 |
| 用户 | 库里只有一个占位用户 | 按 `github_id` 找到或新建用户，项目归属这个用户 |
| 白名单 | health、沙箱回调 | 再加 `/api/auth/*`（登录接口自己判断身份） |
| 退出 | 没有 | `POST /api/auth/logout` 删掉服务端会话 |

## 2. 先说清楚：源码里没有 GitHub 登录

按流程读源码时发现，参考项目的「登录」其实不是 OAuth：内网 TAI 网关把加密身份放进 `x-tai-identity`，后端优先读 staffname header / `qpilot_staffname` cookie，`authenticate()` 是空实现，既不签发 cookie 也没有 session 表和退出接口；前端靠主站 cookie。第三个项目 `qpilot-web-v2` 也是网关注入，它的「太湖 OAuth + PKCE」只是给内网 MCP 授权，不是用户登录。

所以第 9 步基本是**从零实现**。能借鉴的只有通用工程做法：后端统一拼授权 URL、随机 state、`redirect_uri` 由站点地址派生、用户 upsert；源码那些坑要避开：state 无过期/可重放、回调返回 JSON 再靠前端轮询、日志打印 code/token。TAI/staffname 信任链（随便伪造一个 header 就能冒充别人）、内网域名和埋点 SDK 一律不带。

## 3. 「GitHub 登录」到底是谁建用户

**GitHub 只负责证明你是谁，用户记录仍然是 v-code 自己建的。** 就像「用微信登录某个 App」：微信回答「这个人确实是微信号 xxx」，App 拿到答案后在自己的用户表里建账号；你没变成微信的用户，微信也没替 App 建号。

```
你点「用 GitHub 登录」
  → GET /api/auth/github：后端生成 state 存进 cookie，302 到 github.com 授权页
  → 你在 GitHub 输密码并同意（v-code 永远看不到密码）
  → GitHub 带一次性 code 跳回 /api/auth/github/callback
  → 后端拿 code + Client Secret 换 access token，再问一次「这人是谁」
  → GitHub 回答 id / login / avatar_url
  → v-code 在 users 表里按 github_id 查或插一行 ← 用户创建在这里
  → 建一条 auth_sessions 记录，发一张「门票」（httpOnly cookie）
  → 之后所有请求只认这张门票，不再找 GitHub
```

认证（你是谁）外包给 GitHub；授权和会话（你在 v-code 里有哪些项目、能不能操作）完全由 v-code 自己管。GitHub 只在登录那一瞬间参与。

## 4. 用户和「门票」存在哪

- `users` 表在第 1 步的迁移里就预留了 `github_id`（唯一）、`avatar_url`、`name`，**不用加列**。登录时按 `github_id` 查，没有就插一行；`projects.ownerId` 指向这个 id。
- 新增 `auth_sessions` 表（迁移 `0004_condemned_hellion.sql`）：`token_hash`、`user_id`、`expires_at`。cookie 里放的是 32 字节随机串，库里只存它的 SHA-256 哈希——库被拖了也不能直接拿去登录。
- cookie 叫 `vcode_session`：`HttpOnly`（JS 读不到，防 XSS 偷票）、`SameSite=Lax`（跨站 POST 不带）、`Path=/`、7 天有效。当前站点是 HTTP，所以**不能设 `Secure`**，否则浏览器根本不会保存；以后上 HTTPS 时，把 `APP_BASE_URL` 改成 `https://...`，代码会自动打开 `Secure`。
- 退出登录是「把票从登记本里划掉」，不只是清浏览器 cookie：即使有人复制了旧 cookie 也用不了。

## 5. 四个接口与白名单

| 接口 | 作用 |
|---|---|
| `GET /api/auth/github` | 生成 state、种 state cookie、302 到 GitHub |
| `GET /api/auth/github/callback` | 校验 state → 换 token → 取用户 → 建号 → 建会话 → 跳回 `/` |
| `GET /api/auth/me` | 返回当前用户；未登录 401（前端靠它判断该显示哪一页） |
| `POST /api/auth/logout` | 删会话、清 cookie |

白名单只有三处：`/api/health`（健康检查要一直能用）、沙箱回调 `/api/agent/sandbox/claude-session-store/*`（身份由它自己的签名 token 决定）、以及 `/api/auth/*`。其余 `/api` 统一过 `requireAuth`，没票就 401。

## 6. state 是防「别人替你点登录」的

`/api/auth/github` 生成 48 位随机 state，放进一个 10 分钟的 `HttpOnly; SameSite=Lax` cookie，同时拼进 GitHub 授权 URL。回调时比对 cookie 与查询参数，不一致就拒绝，并且**立刻清掉 state cookie**。这样攻击者不能拿自己的 GitHub 授权链接塞给受害者，把受害者的账号绑到攻击者身上。code 本身是一次性的，GitHub 会拒绝重复使用，所以这里不需要再建一张 state 表。

回调失败（拒绝授权、state 不符、GitHub 报错）统一 302 回 `/?auth_error=login_failed`，登录页显示「登录没成功，请再试一次」。错误详情只进服务端日志，不写进 URL，也不打印 code/token。

## 7. 前端怎么配合

- `App.tsx` 启动时调 `/api/auth/me`：`loading` 显示检查中，`anonymous` 显示登录页，通过才渲染路由；
- 401 不靠刷新页面硬来：`baseClient` 和聊天的 `customFetch` 在收到 401 时广播一个 `vcode:unauthorized` 事件，App 监听后把状态切回未登录；
- 请求统一带 `credentials: 'include'`（同源默认就会带 cookie，配了跨域 API 地址时这一句也不能少）；
- `UserMenu` 放在聊天页顶栏和项目列表页，显示头像/名字，点图标调退出接口。

## 8. 配置与部署

新增三个环境变量（模板见 `server/.env.example`、`deploy/.env.example`）：`GITHUB_CLIENT_ID`、`GITHUB_CLIENT_SECRET`、`APP_BASE_URL`。两个凭据都填才启用登录，否则仍用 `local` 占位用户（方便离线开发和跑测试）。

`APP_BASE_URL` 是站点对外根地址，用来拼 `redirect_uri`。**GitHub 会逐字比对这个值**：协议、主机、端口、路径都要和 OAuth App 里注册的回调一致，否则报 `redirect_uri_mismatch`。不填时按请求的 Host 推导，但实测两处都会漂移：部署栈用 `127.0.0.1` 发请求会得到 `127.0.0.1` 的回调；本地 dev 经 Vite 代理后 Host 变成 `localhost:4000`，回调甚至指向用户自己的电脑。所以两个环境都固定 `APP_BASE_URL`（部署 `http://<机器IP>:8080`、本地 dev `http://<机器IP>:5173`）。GitHub OAuth App 允许注册最多 10 个回调地址，把这两个都加进去；域名申请下来后改配置并同步改 GitHub 设置即可。

配套改动：`deploy/nginx/default.conf` 去掉 `auth_basic`，`deploy.sh` 不再生成 `.htpasswd`、`docker-compose.yml` 不再挂载它；nginx 的 `proxy_set_header Host` 从 `$host` 改成 `$http_host`，因为 `$host` 不含端口，后端按 Host 推导回调地址时会丢掉 `:8080`。

## 9. 旧项目怎么办

以前所有项目都归 `local` 占位用户。第一个真实 GitHub 用户登录时，`claimLocalProjects` 把 `local` 名下的项目一次性改到这个用户名下；如果库里已经有别的真实用户，就不再搬，避免把老数据抢给后来的人。

## 10. 涉及的文件

| 文件 | 作用 |
|---|---|
| `server/src/auth/service.ts` | 四个接口、`requireAuth` 中间件、GitHub HTTP 调用、建号与认领 |
| `server/src/db/schema.ts`、`drizzle/0004_*.sql` | `auth_sessions` 表与迁移 |
| `server/src/app.ts`、`index.ts`、`config/env.ts` | 组装鉴权、读环境变量、未配置时回退占位用户 |
| `server/src/middleware/local-user.ts` | 保留，仅测试/离线开发使用 |
| `web/src/services/api/authAPI.ts`、`stores/authStore.ts` | 登录接口与全局登录状态 |
| `web/src/pages/Login/index.tsx`、`App.tsx` | 登录页与路由守卫 |
| `web/src/components/UserMenu.tsx`、`pages/Chat/.../Header.tsx`、`pages/Projects/index.tsx` | 当前用户与退出入口 |
| `web/src/services/api/baseClient.ts`、`hooks/useAgent.ts` | 带 cookie、401 广播事件 |
| `deploy/*`、两个 `.env.example` | 去掉密码门、传入 OAuth 配置 |
| `server/test/auth.test.ts`、web 三个测试文件 | 新增 7 + 6 个测试 |

## 11. 和源码的差异

| 源码 | v-code |
|---|---|
| 内网网关注入 `x-tai-identity` / staffname，后端信任 header | 谁都不信 header，只认自己发的会话 cookie |
| 没有 session 表、没有 logout、`authenticate()` 空实现 | `auth_sessions` + 可吊销的退出登录 |
| 第三方绑定（工蜂/Figma）的 state 无 TTL、可重放，日志打 code/token | state 10 分钟 + 用完即删，日志不含敏感参数 |
| 依赖内网域名、组织架构、埋点 SDK | 只依赖 GitHub 公开 OAuth 接口 |

## 12. 踩过的坑

| 坑 | 处理 |
|---|---|
| 以为「GitHub 登录 = 用 GitHub 的开发能力创建用户」 | 用户建在 v-code 的 `users` 表，GitHub 只回答身份 |
| 注册 OAuth App 需要完整 URL，但还没申请域名 | 表单不验证域名所有权；Homepage URL 填仓库地址，回调可填多个、后续可改 |
| 按请求 Host 推导 `redirect_uri`，换个访问地址就不匹配 | 部署时固定 `APP_BASE_URL` |
| 注册 OAuth App 时只填了首页地址、漏填后端回调，授权页报 `Be careful! The redirect_uri is not associated with this application` | 把服务端 `/api/auth/github` 发出的 `redirect_uri` 逐字填进 Authorization callback URL 并保存；多个环境各加一条 |
| nginx `$host` 丢端口 | 改成 `$http_host` |
| 本地 dev 经 Vite 代理后 Host 变成 `localhost:4000`，回调指向用户电脑 | 本地 `server/.env` 也固定 `APP_BASE_URL` 为浏览器实际访问的前端地址 |
| HTTP 站点设了 `Secure` cookie 会完全登不进去 | 按 `APP_BASE_URL` 协议决定，HTTP 时不开 |
| `/api/auth/*` 也被 requireAuth 挡住就永远登不进去 | 登录路由挂在中间件之前，`/me` 自己返回 401 |
| 401 时简单粗暴 `location.reload()` 配合 `/me` 会死循环 | 改成广播事件，且 `/api/auth/*` 不广播 |
| 新增迁移后本地 dev 库没跑 `pnpm db:migrate`（第 8 步踩过） | 实现时同步给本地 5433 库补了 0004 |

## 13. 常用命令

```bash
# 本地开发库补迁移（每次新增迁移都要）
cd server && pnpm db:migrate

# 两端测试
cd server && pnpm test
cd web && pnpm test

# 重建部署栈
cd deploy && ./deploy.sh

# 不改浏览器、快速看授权跳转对不对
curl -s -D - -o /dev/null http://127.0.0.1:8080/api/auth/github | grep -iE '^location|^set-cookie'
```

## 14. 验收清单

- server 89 个测试通过（1 个 e2e 按需跳过），web 35 个通过；两端 `tsc --noEmit` 与构建通过。
- 开发库与部署库都跑完迁移 0004，`auth_sessions` 表存在。
- 部署栈实测：`/api/health` 200、静态首页 200（不再要求 Basic 密码）、`/api/auth/me` 401、`/api/projects` 401、`/api/auth/github` 302 到 github.com 且种下 `HttpOnly; SameSite=Lax` 的 state cookie。
- 授权跳转里的 `redirect_uri` 在部署栈固定为 `http://<机器IP>:8080/api/auth/github/callback`、本地 dev 固定为 `http://<机器IP>:5173/api/auth/github/callback`；两个都要在 GitHub OAuth App 里注册，逐字一致。
- 本地 5173 开发服务已重新加载配置：`/api/auth/github` 302、`/api/auth/me` 401、`/api/projects` 401。
- 回调换 token、建号、发会话、退出、过期、state 校验、旧项目认领都由 mock GitHub 的后端测试覆盖。
- 真实浏览器登录已在 5173 走通（2026-11-30）：库里有 1 条 `auth_sessions`、1 个 `github_id` 用户，服务端无回调失败日志。第一次失败是因为 OAuth App 漏填后端回调地址，补填后通过。

## 15. 动手练习

1. 故意把 `APP_BASE_URL` 改错一个端口，看看 GitHub 是不是报 `redirect_uri_mismatch`。
2. 在数据库里把某条 `auth_sessions.expires_at` 改成昨天，刷新页面看会不会被请回登录页。
3. 复制一份 `vcode_session` cookie，退出登录后用它请求 `/api/projects`，想想为什么还是 401。
4. 把 state cookie 的 `SameSite` 改成 `Strict`，走一遍登录，看看会发生什么。

## 小结

这一步把「谁在用这个系统」从一个占位字符串变成了可验证的身份：GitHub 负责证明身份，v-code 负责建号、发票、验票、销票。关键不是调通 GitHub 的接口，而是划清边界——**认证可以外包，授权和会话必须自己握在手里**；再把 state、cookie 属性、白名单、回调地址这些容易漏的细节补齐。域名申请下来后，只要改 `APP_BASE_URL` 并同步 GitHub 的回调设置，换成 HTTPS 时 cookie 的 `Secure` 也会自动打开。
