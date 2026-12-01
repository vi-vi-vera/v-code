# 第 12b 步：静态网站发布（前端）

**这一步的目标**：给右侧工作区加一个「发布」tab，让用户点一下就能把当前项目发布成静态站点，看到构建进度、拿到访问地址、翻部署历史、重新发布和下线。这一篇只讲前端，服务端一行未改。

> 打个比方：12a 已经把「展柜」和「门牌号」都做好了，但那是后台的仓库管理员在忙。12b 给用户装了一块控制面板：一个按钮下单、一块进度牌、一个可以直接点开的门牌链接、一本发布台账，以及一个「撤展」按钮（需要二次确认）。

---

## 1. 源码是怎么做的

- **入口**：工作区侧栏有 `deploy` tab，`DeployTabPanel.tsx`（1551 行）是主面板，含域名输入/绑定/解绑、部署记录、运行状态二级页、SSE 进度与日志、下线确认；`DeployPage.tsx` 只是一个懒加载的页面壳。移动端预览顶栏的 Rocket 按钮会开一个全屏弹窗，复用同一个面板。
- **发起方式**：`deployAPI.ts` 的 `deployProject()` 用 `fetch + ReadableStream` 解析 SSE 事件流，把构建日志一行行推到界面；另有「Agent 部署」主路径（`useChatCommandStore` 的 `deploy-preflight` 指令 → `ChatPanel` 以 `workflowMode/workflowPayload` 发聊天 → 后端调部署接口）。旧的 SSE 直连按钮已被 `{false && ...}` 隐藏，`DeployContent.tsx` 全仓无引用。
- **联动**：`useLayoutStore.pendingAction === 'deploy'` 驱动工作区切 tab；`usePreviewStore.deployError` + `useChatAlerts.ts` 在部署失败时提示「点击自动修复」；`projectAPI.ts` 的 `ProjectSummary.hasDeployment` 决定首页项目卡片上的「已部署」徽标。

v-code 有意简化：不做自定义域名 / 绑定解绑 / 黑名单、不做 SSE 日志流（改成和预览面板一致的 2 秒轮询）、不做 Agent 部署流程，也不做全屏独立页（右侧工作区宽度有限，做成第四个 tab 更省地方）。

---

## 2. v-code 12a 已经给了什么

12a 的四个接口已经就绪，12b 只需要调它们：

| 接口 | 返回 |
|---|---|
| `POST /api/deploy/:sessionId` | 202，`{ deploymentId, hash, url, status: 'building' }`，构建在后台跑 |
| `GET /api/deploy/:sessionId` | `{ deployments[], hash, url, activeDeploymentId }` |
| `GET /api/deploy/:sessionId/status/:deploymentId` | 单条部署记录（轮询用） |
| `POST /api/deploy/:sessionId/:deploymentId/offline` | `{ offlined: true }` |

站点地址 `url` 是同源相对路径 `/deploy/{hash}/`，由后端下发，前端不自己拼。这个地址**不需要登录**就能打开，所以可以直接「新窗口打开」给别人看。

---

## 3. 逐个文件看这次改了什么

### 3.1 `web/src/services/api/types.ts` 与 `deployAPI.ts`（新文件）

新增 `DeploymentStatus`（building / success / failed / offline）、`DeploymentInfo`（一条部署记录的字段）、`DeploymentList`（历史 + 当前站点地址 + 生效记录 id）、`StartDeployment`（一键发布立刻返回的 building 记录）四个类型。`deployAPI` 只封装那四个接口，照旧走 `baseClient.request` 统一解包 `{ code, status, data }`。

### 3.2 `web/src/pages/Chat/components/workspace/DeployPanel.tsx`（新文件）

面板的状态与交互：

- `load()` 拉部署历史，同时**检查有没有 building 记录**，有就把 `pollingId` 续上——这样用户切走 tab 再回来（组件重新挂载）不会丢掉构建进度；
- 有 `pollingId` 时每 2 秒调一次 `getStatus`，一旦不再是 `building` 就停止轮询、重新拉历史、弹成功或失败提示。这是 `PreviewPanel` 里 `starting` 状态轮询的同一套写法；
- 顶栏显示站点地址（未发布时显示「还没有发布」）、「新窗口打开」按钮（没有生效记录时禁用）、「发布网站」/「重新发布」按钮（构建中禁用并显示「构建中…」）、「下线」按钮（有生效记录才出现）、刷新按钮；
- 下线用**受控 Popover** 二次确认（11b 踩过非受控 Popover 恢复后不关闭的坑），成功后关掉确认框、刷新历史、弹提示；
- 历史列表按后端给的倒序展示：状态标签（构建中 / 已发布 / 失败 / 已下线分色）、时间、文件数与大小、失败原因、当前生效那一版的标记；空态提示点「发布网站」。

**为什么下线按钮只在顶部出现一次**：后端 `offlineDeployment` 会把该项目所有 `success` 记录标 `offline`（12a 的语义是下线整个站点），不是单条记录的操作。把它放在每条历史记录上会让人误以为只下线那一条。

### 3.3 `web/src/pages/Chat/components/workspace/WorkspacePanel.tsx`

`Tab` 从三个变四个，加「发布」按钮和 `<DeployPanel sessionId={sessionId} />`。渲染分支改成显式 `tab === 'history'` / `tab === 'deploy'`，避免以后再加 tab 时落错分支。

**命名**：顶栏已经有「历史」（切换历史对话线程），工作区已有「版本」，所以这一步用「发布」，三个按钮互不重名——11b 踩过同名按钮让 `App.test.tsx` 的 `/历史/` 选择器匹配到两个元素的坑。

### 3.4 服务端一行未改

12b 没有动 `server/`，也没有改 nginx / Vite 代理（12a 已加 `/deploy` 转发）。这是拆两步的好处：前端只消费已经验证过的接口。

---

## 4. 一次完整的用户操作

1. 右侧点「发布」tab，面板拉历史；没发布过时显示空态。
2. 点「发布网站」→ `POST /api/deploy/:id` 立刻返回 building → 按钮变「构建中…」并禁用 → 每 2 秒查状态。
3. 后端在沙箱里构建、存产物、写 success → 轮询查到 → 自动刷新历史、弹「发布成功」→ 顶栏出现站点地址。
4. 点「新窗口打开」把 `/deploy/{hash}/` 发给别人看（无需登录）。
5. 改了代码再点「重新发布」→ 新记录、地址不变、内容更新，历史里多一条。
6. 点「下线」并二次确认 → 地址 404，历史保留；再发布又恢复。

---

## 5. 怎么验证

- `DeployPanel.test.tsx`（8 个）：空态与按钮禁用状态、历史状态/文件数/失败原因/当前生效标记、发布后构建中保持禁用、构建成功后刷新历史并恢复按钮、构建失败、已发布时按钮变「重新发布」且下线必须二次确认、接口报错可点刷新重试、发布接口失败不进轮询。
- `WorkspacePanel.test.tsx` 新增 1 个：切到「发布」tab 显示面板并调用 `listDeployments`；其余 7 个原有测试不受影响（补了 `deployAPI` 的 mock）。
- 全量：web **68 个测试通过**（原 59 + 新增 9）、`tsc --noEmit` 通过、`vite build` 通过（4249 模块 / 43.91s）、`git diff --check` 干净；5173 代理下 `POST/GET /api/deploy/...` 返回 401（到鉴权）、`/deploy/nonexistent/` 返回 404（静态路由生效）。
- 两个测试踩到的断言问题：`/还没有发布/` 同时匹配顶部状态与空态提示（改精确文本）；轮询测试里默认 `getStatus` 直接返回成功会让「构建中」一闪而过（拆成「保持 building」与「成功后刷新」两个用例）。

**还需要在浏览器里确认**：刷新 5173 → 让 AI 生成一个 Vite 项目 → 点「发布网站」看进度 → 打开站点 → 改代码重新发布 → 下线。本机没有浏览器自动化工具，这一步由人工确认。

---

## 6. 与源码的差异（有意简化）

| 项 | 参考项目 | v-code 12b | 理由 |
|---|---|---|---|
| 进度 | SSE 流式构建日志 | 2 秒轮询状态 | 复用 PreviewPanel 模式，少一条流 |
| 域名 | 自定义前缀、绑定/解绑、保留前缀黑名单 | 后端下发的固定同源地址 | 没有域名和泛解析 |
| 页面结构 | 独立 deploy tab 页 + 全屏弹窗 + 1551 行面板 | 工作区第四个 tab，一个面板 | 右侧宽度有限 |
| 状态管理 | `usePreviewStore` / `useChatCommandStore` / `useLayoutStore` 多处联动 | 组件内 state | 无 Agent 部署、无自动修复提示 |
| 发起方式 | Agent 部署指令 + 旧 SSE 直连 | 一个按钮直接调接口 | M4 只要求一键部署 |

**已知限制**：不展示构建日志（失败时只有后端返回的错误摘要）；轮询是 2 秒一次、只在面板挂载期间进行（切回来会靠 `building` 记录续上）；部署成功后不会自动刷新文件树与预览（构建产物是快照，不修改工作区）；站点公开可访问，知道地址的人都能打开。

---

## 7. 下一步

第 12 步（静态网站发布 M4）到此完整。之后是 MCP/Skill、OpenSandbox、容器部署。
