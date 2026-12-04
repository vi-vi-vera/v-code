# 第 15 步：从 Git 仓库导入项目

这一步把「从 GitHub 拿一份现成代码」变成首页输入框下方的「从 Git 导入」按钮（与源码首页入口位置一致）。用户填仓库地址 → 平台建项目并后台 clone → 自动跳到「全部项目」页看进度 → **导入成功后自动打开该项目页**。项目列表页只负责显示状态，**不再重复放入口**。

## 为什么要「导入中」这个状态

clone 一个仓库可能要几秒到几十秒。最初的写法是：先建项目 → 请求里同步等 clone → 失败就把项目删掉。这样有两个毛病：**clone 期间用户刷新列表会看到一个空项目**，而且失败后一点痕迹都不留，不知道发生了什么。

所以按方案 B 改成：项目先建好，同时插一条「导入任务」记录，接口**立刻返回 202**；后台慢慢 clone，前端按状态轮询。失败时项目保留，列表上写明原因，用户想删再删。

一句话记住：**项目 = 已经占好的位子，导入任务 = 正在进行中的搬运**。位子和搬运分开记，才有地方表达「还没搬完」。

## 一轮流程

1. 首页弹窗提交 → `POST /api/projects/import-git` 校验 URL/分支，往 `projects` 插一行、往 `project_import_jobs` 插一条 `pending`，立即返回 `{ project, jobId, status: 'pending' }`（202）。
2. 后台 `startImportJob()`：`pending → running` → `sandbox.ensure()` → 在 `/workspace` 里跑 `git clone --depth 1 [--branch b] <url> .`（120 秒超时）→ 成功标 `success`，失败标 `failed` 并写原因。进程内 `inFlight` 集合防同一项目重复跑，数据库还有「活跃任务唯一索引」兜底。
3. `GET /api/projects` 把每个项目最近一条任务的状态 `importStatus` / `importError` 一起返回；前端有 `pending`/`running` 时每 2 秒刷一次状态（只更新状态字段，不重置分页）。
4. 提交成功后首页跳到 `/projects` 看进度：首页把本次项目 id 记在 `sessionStorage`（只记 id，不记 URL 或凭证，关掉标签页就失效），列表页轮询到它的状态变成 `success` 就自动 `navigate('/code/:id')`；**失败则留在列表页**看原因，不跳。**项目列表**项：导入中显示「导入中…」并**不能点进聊天页**（避免看到空工作区）；失败显示「导入失败：原因」；成功后恢复成普通链接。首页「最近项目」会过滤掉 `pending`/`running` 的项目，免得从首页点进还没 clone 完的空沙箱。

服务重启时 `recoverStaleImportJobs()` 把残留的 `pending`/`running` 标成 `failed`，否则前端会永远轮询一个再也不会更新的任务——和 12a 发布记录的自愈是同一个思路。

## 迁移 0008：为什么要这张表

`project_import_jobs` 字段很精简：`project_id`（外键级联）、`source_url`、`branch?`、`status(pending|running|success|failed)`、`error?`、三个时间戳。没有 `step`、没有重试记录、没有成本。

它解决的就是上一轮讨论的那个问题：**项目已经存在，但还没准备好，系统里必须有个地方记这件事**。源码也有一张 `project_import_jobs`，但那是为异步长任务 + 前端轮询 `step` 设计的，字段多得多；这里只取够用的部分。

## 安全边界

- **零凭证**：首版只支持公开 GitHub 仓库。URL 白名单 `^https://github.com/{owner}/{repo}(.git)?$`，拒绝 http、user@、端口、query、`..` 和 shell 元字符；分支名同样白名单，禁止 `-` 开头（会被 git 当成参数）。
- 所有参数用 `quoteArg()` 单引号包裹后再拼命令；`sandbox.exec` 又是把命令当位置参数传给容器，双重防护。
- **不放 token**：不扩 GitHub OAuth 的 `repo` scope、不加密落库 token、不把 `oauth2:<token>@` 拼进 URL（源码内网 Git 那套会把它写进 `.git/config`）。`source_url` 只存公开地址。
- `.git` 本来就在 `IGNORE_DIRS` 里，所以 clone 下来的仓库元数据不会进文件树、版本快照或发布产物。
- 错误信息不回显完整命令；GitHub 对「不存在 / 私有」仓库会回 `could not read Username`，会被翻译成「仓库不存在或不是公开仓库」，免得用户以为要填凭证。

## 真实沙箱验证

- 导入 `https://github.com/octocat/Hello-World.git`：接口返回 `pending` → 后台变 `success` → 文件树出现 `README`，**没有 `.git`**。
- 导入一个不存在的仓库：状态变 `failed`，错误是「仓库不存在或不是公开仓库（首版只支持公开 GitHub 仓库）」，**项目仍在数据库里**，列表也带同样的状态与原因。

## 验证结果

- 后端新增 9 个单测（URL/分支白名单、命令转义、友好错误、202 与初始 pending、后台成功/失败、失败保留项目、活跃任务唯一索引、重启恢复）；server 全量 **169 通过 / 1 跳过**。
- 前端新增 11 个单测（弹窗表单与可选字段、错误提示、首页入口与提交后跳转、首页最近项目过滤导入中项目、列表徽标、导入中不可进入、2 秒轮询、列表页不重复放入口、成功后自动跳项目页、失败不跳）；web 全量 **98 通过**、runner 20 通过。
- 三端 tsc、server / runner / web build（45.17s）通过；`drizzle-kit generate` 显示 No schema changes（0008 已生成）；5173 代理下新接口返回 401（到鉴权＝路由与代理生效）；`git diff --check` 与脱敏扫描干净。

## 限制与有意不做

- 只支持公开 GitHub 仓库；私有仓库 PAT、企业内网 Git 平台 / 内部 API 都不做。
- 不做 commit / push / 分支管理 / Git 面板、失败自动重试、取消导入、任务 `step` 细分、zip 导入。
- clone 后不自动建版本、不自动同步文件、不自动启动预览（预览仍按 10b 的启动清单按需拉起）；**导入成功会自动打开项目页**（这一条按用户要求从「不做」改成「做」）。
- `--depth 1` 只拉最新一次提交；120 秒超时后任务标失败。

## 与源码的对应

源码是企业内网 Git 平台的 OAuth + 加密 token + 列仓库 API + `POST /clone` + `project_import_jobs` 轮询 + clone 后建版本/同步/启动预览。v-code 保留了「建项目 → 异步任务 → 轮询 → 状态可见」这条主干，把仓库来源换成公开 GitHub、把凭证整条链路删掉，并简化了任务表和后续动作。
