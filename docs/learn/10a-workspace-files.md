# 第 10a 步：工作区文件树与在线编辑

**这一步的目标**：让 AI 写出来的代码不再只躺在沙箱里。聊天页右边多一块「文件」面板：能看到项目里有哪些文件、点开能看内容、改完点保存能写回沙箱。

> 打个比方：以前 AI 在一个上锁的房间（沙箱）里干活，我们只能听它汇报「我写了 hello.txt」；这一步给房间开了一扇窗（文件列表）和一双手套（编辑器），能看见、能改，但人还是不进房间。

**怎么体验**：

1. 打开聊天页（`/code/:id`），右边出现「文件」面板；
2. 让 AI 生成一个项目，一轮结束后面板自动刷新出文件树；
3. 点 `src/main.ts`，右侧出现 Monaco 编辑器显示内容；
4. 改一行，点「保存」或按 Ctrl/Cmd+S，提示「已保存」，沙箱里文件真的变了；
5. AI 正在跑的时候保存会被拒绝（423），避免两边同时写同一份文件。

---

## 1. 源码是怎么做的

参考项目把「文件编辑」和「实时预览」做成两个互不相关的 tab，本文只讲文件这一半（预览是第 10b 步）。

- **接口**：`src/api/routes/workspace.routes.ts` 的 `POST /api/workspaces/files/list|read|sync|delete`（新版 body 带 `sessionId`）；旧版 `session.routes.ts` 用路径参数；`workspace.controller.ts` 只做参数适配，真正实现在 `session.controller.ts` 的 `getWorkspaceFileList` / `getWorkspaceFile` / `syncWorkspaceFiles`。
- **数据结构**：列表是平铺的 `WorkspaceFileInfo { path, type, size, mimeType, content? }`；保存是 `files: Record<路径, 内容>` + `deletedPaths: string[]`，**没有独立的重命名接口**（写新路径 + 删旧路径）。单个文件失败不中断整批，最后返回失败清单。
- **数据源**：按 `useSandbox` 分本地磁盘 / 沙箱 / COS 三套，甚至能从版本存档兜底；沙箱分支用 `sandboxManagerService.writeFile()` 配 `mkdir -p`（`session.controller.ts:1894-1953`）。
- **防护**：`src/utils/workspace.ts` 的 `getWorkspaceFilePath` 检查空路径、`..`、绝对路径、resolve 之后是否仍在目录内；文本读取 1MB 截断；**只有保存接口**挂了 `checkSessionPermission("write")`。
- **前端**：`FilesPage` 左边文件树（`FileTree` + `@pierre/trees`），右边 Monaco（`CodeEditor` 多 tab、脏状态、撤销栈、Ctrl/Cmd+S），另外还有全文搜索和 zip 下载。

## 2. 我们为什么这样改

| 源码 | v-code | 原因 |
|---|---|---|
| 本地磁盘 / 沙箱 / COS 三套数据源 | 只有沙箱 | v-code 没有对象存储，也不在宿主机存项目文件 |
| 列表返回目录项和 mimeType | 只返回平铺的文件路径 + 大小，目录由前端拼 | 前端本来就要把平铺路径组成树；少传用不上的字段 |
| 独立的「删整个工作区」接口 | 不做，已有 `DELETE /api/sessions/:id` | 避免两个入口删同一份数据 |
| 协作者权限表 | 复用 `findOwnProject` + 会话 cookie | 目前是单用户 owner |
| Monaco 多 tab、撤销栈、搜索、下载 | 单文件、脏状态、保存快捷键 | 先把「能看能改能存」跑通 |

**接口路径与源码保持一致**（方案 B 的约定）：`POST /api/workspaces/files/list|read|sync`，`sessionId` 就是项目 ID。

## 3. 后端：四个新方法 + 三个接口

### 3.1 沙箱能力（`server/src/sandbox/types.ts`、`sandbox/docker.ts`）

`SandboxProvider` 新增 `listFiles / readFile / writeFile / deleteFile`。为什么放在接口里？「读文件」本质是沙箱能力，将来换 OpenSandbox 时只要换一个实现，路由不用改。

四个方法都复用已有的 `exec`（在容器里跑一条命令）：

- `listFiles`：`find . -type f ... -printf '%P\t%s\n'`，过滤 `.git`、`node_modules`、`dist` 等；忽略清单放在 `workspace/paths.ts` 的 `IGNORE_DIRS`，与第 8 步的版本存档共用一份，不会两边漂移。
- `readFile`：先 `stat -c %s` 拿大小，再 `head -c 1MB | base64 -w0`，在 Node 里解码。**为什么走 base64**：直接把文件内容当文本从 Docker 流里读出来，二进制字节会被 UTF-8 解码替换成乱码，还可能被 shell 解释；base64 是纯 ASCII，一路不会变形。发现 NUL 字节就拒绝（二进制文件不支持在线编辑），超过 1MB 只返回前 1MB 并标记 `truncated`。
- `writeFile`：`mkdir -p 目录 && cat > 文件`，内容走 `exec` 的 `stdin`，不出现在命令行里；
- `deleteFile`：`rm -f -- 文件`，目录删不掉会算作一次失败。

`exec` 是流式的，文件接口要「一条命令、等结果」，所以加了 `collect()` 把 stdout / stderr / exitCode 收起来。

### 3.2 路径校验（`server/src/workspace/paths.ts`）

`normalizeWorkspacePath` 拒绝：空路径、含 `..`、绝对路径、shell 元字符（单引号、反引号、`$`、`;`、管道、控制字符等），再用 `path.posix.normalize` 规范化一次，确保结果仍是 `/workspace` 下的相对路径；`shellQuote` 用单引号把路径包起来。这样用户给的路径永远拼不出第二条命令。接口层用 `safePath` 把这些普通 Error 统一转成 400。

### 3.3 路由（`server/src/routes/workspaces.ts`）

- `list` / `read`：先 `findOwnProject`（不存在或不是自己的项目都返回 404），再调沙箱；
- `sync`：整批路径先全部校验 → 任一不合法就整批拒绝；单文件 ≤ 1MB、一次 ≤ 50 个文件；再 `assertProjectIdle` 检查 AI 是否正在同一个项目里跑（423）；最后逐个写 / 删，失败的不中断，返回 `syncedFiles / failedFiles / deletedFiles / failedDeletes / errors`。
- `assertProjectIdle` 抽到 `routes/projects.ts`，第 8 步的版本恢复也改用它，避免两处各写一遍查询。
- `app.ts` 把 `/api/workspaces/files/sync` 的 `express.json` 放宽到 5MB（其余接口仍是 1MB）。这个中间件必须放在全局 1MB 解析器**之前**，否则会先被全局解析器拦掉。

## 4. 前端：双栏 + 文件树 + 编辑器

- `pages/Chat/index.tsx`：顶栏下面包一层横向 flex，左边 `ChatPanel`，右边 `WorkspacePanel`（窄屏隐藏）。
- `workspace/FileTree.tsx`：后端给的是平铺路径，前端用 `buildTree` 逐段拼出目录 Map，目录排前面、同级按名字排序，目录可折叠。
- `workspace/WorkspacePanel.tsx`：持有文件列表、当前文件、原始内容 `content` 与编辑器草稿 `draft`，两者不同就是「未保存」。刷新时机有三个：进入页面、手动点刷新、**AI 从运行中变空闲**（订阅 `useSessionStore.isChatRunning`），不用定时轮询。切换文件时若有未保存改动会先确认。
- `workspace/CodeEditor.tsx` + `monaco-setup.ts`：Monaco 默认从外部 CDN 加载编辑器，这里改成用本地 `monaco-editor` 包，并用 Vite 的 `?worker` 打包语法检查用的 worker，离线也能用；按扩展名映射语言，Ctrl/Cmd+S 保存。
- `services/api/fileAPI.ts` / `types.ts`：三个接口的类型与封装。

**宽度调节**：聊天页与工作区里各放一条 `ResizeHandle`，分别调整「聊天区 ↔ 工作区」和「文件树 ↔ 编辑器」。按下后把 `mousemove` / `mouseup` 监听挂到 `window` 上（拖出细窄的分隔条也不会丢事件），松开自动解绑；宽度存聊天页的 state，用 `clamp` 限制最小值，免得把某一块拖没。工作区默认占屏宽的 58%，聊天区因此在宽屏上不会拉得太宽，需要时拖第一条分隔条即可。

**窄宽度为什么曾溢出**：flex 子项默认 `min-width: auto`，从聊天页 → `ChatPanel` → 消息列表 → 单条消息这条链上只要有一层缺 `min-w-0`，内部最宽的不可断内容就会把整行撑破；工具卡片里的 diff 行原本还用了不换行的 `whitespace-pre`。现在每一层都补了 `min-w-0`，长 diff 改成 `whitespace-pre-wrap break-all`，页面容器加 `overflow-x-hidden` 兜底；拖拽上限也改按容器的 `clientWidth` 计算（不再用 `window.innerWidth`），窗口变窄时会把工作区收回来。

## 5. 容易踩的坑

1. monaco-editor 0.58 的 `exports` 把子路径映射到 `esm/vs/*.js`，worker 要写 `monaco-editor/editor/editor.worker?worker`，**不能**写全 `esm/vs/...`，否则 Rollup 找不到文件。
2. `find -printf '%P\t%s\n'` 在 TS 字符串里要写成 `\\t` / `\\n`，否则还没到 shell 就被 JS 变成真的制表符和换行。
3. 路径校验抛的是普通 Error，接口层不转成 `HttpError(400)` 的话，Express 会当成 500。
4. 给 `SandboxProvider` 加方法后，所有假沙箱（`test/helpers.ts`、`version.test.ts` 的 `SnapshotSandbox`、`run-agent.test.ts`）都要补齐，否则 TypeScript 直接报错。
5. `versions` 表里的 archive 是整包 tar.gz，**只用于恢复**，不能当文件树的数据源；文件树必须实时读沙箱。
6. 页面级测试常用统一 fetch mock，文件列表接口返回的数据可能不符合预期，取 `files` 时要用 `Array.isArray` 兜住，别让整页崩掉。

## 6. 怎么验证

```bash
# 后端：接口测试（含路径穿越、二进制、423）
cd server && ./node_modules/.bin/vitest run test/workspace.test.ts

# 前端：工作区面板测试
cd web && ./node_modules/.bin/vitest run src/pages/Chat/components/workspace/WorkspacePanel.test.tsx
```

真实验证：用真实 Docker 沙箱跑 `listFiles / readFile / writeFile / deleteFile`，写入 `src/hello.txt` 后能列出路径与 25 字节大小、读回中文内容与换行；含 NUL 字节的文件被拒绝；删除后列表里消失；`../evil` 被拒绝。

浏览器里：让 AI 生成项目 → 右侧文件树出现 → 点文件显示内容 → 改一行保存 → 沙箱里 `cat` 是改后的内容。

## 7. 和源码的差异、下一步

差异见第 2 节表格。**第 10b 步**才是实时预览：`.vcode.json` 启动清单、dev server 后台常驻、同源路径反代 `/preview/{projectId}/` 到容器 3000 端口、iframe 与状态轮询。本步没有碰预览，也没改 nginx / compose / 环境变量，所以**不需要新的数据库迁移**（`drizzle-kit generate` 应显示 `No schema changes`）。

## 小结

- 文件编辑与预览是两件事，本步只做前者；
- 「能看能改能存」的最小闭环是：路径校验 → 沙箱读写 → 三个接口 → 前端树与编辑器；
- 所有写操作都要先确认「AI 没在同时写」，否则会互相覆盖。
