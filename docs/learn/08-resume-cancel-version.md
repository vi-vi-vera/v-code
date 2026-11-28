# 第 8 步：刷新不断活、喊停就停、给文件拍照片

**这一步的目标**：以前刷新页面会把正在干活的 AI 打断；现在关掉页面只是"关掉电视"，后台照样把这一轮跑完，回来还能看到内容。另外，每轮正常结束会给沙箱里的文件拍一张"照片"，随时能恢复回去。

> 本文尽量用大白话。用到的"账本""照片""电视"都是打比方，括号里会给出真正的名字。

**怎么体验**：

1. 浏览器打开 `http://<机器IP>:8080`，发一句让 AI 建文件的任务；
2. 回复还没写完时按 F5 刷新：页面先显示已经写进账本的内容，再每 2 秒把后面的补回来；
3. 这一轮结束后，助手消息下面多出一张"存档"卡片，写着耗时和文件数；点回退图标、二次确认，文件就回到那一轮的样子；
4. 再发一条长任务，点"停止"：这一轮显示"已取消"，**不会**生成存档。

---

## 1. 以前和现在有什么不一样

| | 以前 | 现在 |
|---|---|---|
| 刷新页面 | 浏览器断开 SSE，后端以为用户不要了，把这一轮标成 `cancelled` | 后台继续跑完并落库，刷新后靠轮询把内容补回屏幕 |
| 取消 | 只有点"停止"能取消，但刷新误伤也走同一条路 | 只有 `POST /api/conversations/:id/cancel` 会取消 |
| 文件 | 改了就改了，回不去 | 每轮正常结束自动拍存档，卡片上一键恢复 |
| 耗时 | 挂在助手消息末尾 | 挂进存档卡片（源码的位置）；没有存档的轮次才用时间戳兜底 |

## 2. 第一件事：把"看的人"和"干活的人"分开

以前后端是这样想的：**"网页和我之间的管子断了 = 用户不要了"**。于是 `res.on('close')` 一触发就 `controller.abort()`，AI 当场停工，这一轮被标成 `cancelled`。6b 做的"刷新后每 2 秒轮询"因此几乎没用——还没开始补，活就已经被砍掉了。

现在把两件事拆开（`server/src/routes/agent.ts`）：

```
浏览器 ← SSE 连接 ← [后台有个小工在循环读 chunks] ← 一轮对话（生产者）
                          │
                          └─ 写不出去就跳过，但循环照样读完
```

- 接口先把响应头发出去，然后启动一个**后台任务**去消费 `started.chunks`；
- 每拿到一块，`writeSse` 先看 `res.destroyed`：管子还在就写，断了就跳过；
- 没有任何地方因为"客户端断开"去 `abort()`。

打个比方：这更像**电视直播**。你把电视关了，电视台还在播，重新打开电视看到的是后面的节目，不是把节目停掉。源码用 Redis 把每一块事件都存起来，可以做到"从断开那一块接着逐字显示"；v-code 更省事，做的是下面第 3 节的"补账本"。

真正要停，只有一条路：前端点停止 → 调 `POST /api/conversations/:id/cancel` → 后端 `AbortController.abort()` → `DockerSandboxProvider` 收到 abort 后按进程组 `kill -TERM`，沙箱里的 runner 随之退出（`server/src/agent/chat.ts`、`server/src/sandbox/docker.ts`）。源码用 `pkill -TERM -f claude-code-runner.js`，效果相同。

## 3. 刷新之后，内容怎么回到屏幕

关键词是**账本（数据库）才是真身，屏幕只是投影**。

1. AI 每说一句，后端 200ms 一次把消息片段增量写库（`src/agent/message-writer.ts`），所以跑到一半时库里已经有部分内容；
2. `GET /api/sessions/:id` 返回 `streamStatus.hasActiveStream`：后端内存里记着本进程正在跑的轮次（`activeRuns`）；
3. 刷新后 `useAgent.ts` 看到 `hasActiveStream` 为真，就每 2 秒拉一次会话，用 `reconcilePersistedMessages` 把库里的内容**补进**现有消息，而不是整块 `setMessages` 替换——整块替换会让消息重新挂载、界面闪烁；
4. 一轮从"运行中"变成"已结束"时，再拉一次做最终回填。这里有个容易漏的细节：`chat.ts` 里收尾顺序是 `writer.flush()` → 落库 + 拍存档 → 才从 `activeRuns` 删除。所以最后一次轮询拿到的是**带存档**的完整会话，不会出现"界面说结束了但卡片还没出来"。

> 为什么这不是"真正的断线续传"？源码的主路径是 AI SDK 的 `useChat({ resume: true })` + `resumeStream`：事件带编号存进 Redis，重连时从 `Last-Event-ID` 补漏，服务重启后流已丢失就返回 204，再用 `getMessagesSince(sequenceNumber)` 兜底。v-code 没有 Redis，也没有事件序号表，直接实现了**最下面那层兜底**：断开后后台继续跑 + 前端轮询账本。代价是刷新瞬间不会接着逐字输出，好处是不引入新组件，内容一条不丢。

## 4. 第二件事：喊停就停，以及"上次没关干净的进程"

| 场景 | 谁发起 | 结果 |
|---|---|---|
| 点"停止" | 前端 `stop()`：先 `cancelConversation`，再断本地流 | 状态 `cancelled`，沙箱 runner 被信号停掉 |
| 刷新 / 关标签页 | 没人取消 | 后台跑完，状态 `completed`，生成存档 |
| 服务重启 | 没人取消，但内存里的 `activeRuns` 空了 | 启动时 `recoverStaleRuns()` 把遗留的 `running` 标成 `failed`，并 `pkill` 沙箱里残留的 runner |

最后一条对应源码的 `conversation-running-recovery.service.ts`。v-code 的沙箱是**常驻容器**（一个项目一个），不像源码每次用完就删，所以如果不主动杀掉残留进程，它会继续跑完、继续消耗模型额度。`pkill -TERM -f '[r]unner.mjs'` 里那个方括号是老技巧：避免命令行自己匹配到自己。

**取消和失败都不拍存档**：照片只记录"这一轮正常干完的样子"，半途而废的状态不值得恢复。

## 5. 第三件事：给文件拍照片

新增一张表 `versions`（迁移 `server/drizzle/0003_luxuriant_talon.sql`），一轮对话唯一对应一条记录：

| 字段 | 大白话 |
|---|---|
| `conversation_id` / `project_id` | 这是哪一轮、哪个项目的照片 |
| `duration_ms` | 这一轮跑了多久（源码 `versions.duration`） |
| `files_count` / `total_size` | 照片里有多少文件、多大 |
| `archive` | 照片本体：`tar.gz` 打包后再 base64 成文本 |
| `status` / `failure_reason` | `ready`（可用）或 `failed`（打包失败，写上原因） |

拍照片发生在 `src/version/service.ts` 的 `createSnapshot()`，只有 `status === 'completed'` 才会调用：

1. 在沙箱里执行一条组合命令：`find` 找文件 → `tar` 打包 → `base64` 变成文本，让后端接得住；
2. 过滤清单照着源码：`node_modules`、`.git`、`dist`、`build`、缓存目录、`*.log`，单文件小于 10MB，整条命令最多跑 10 秒；
3. 后端校验：是不是合法 base64、有没有 gzip 魔数 `1f 8b`、解压前不超过 20MB；
4. 再数一次文件数，写进 `versions`。

**为什么直接存数据库？** 源码把 tar.gz 传到对象存储，表里只存一个链接。v-code 还在自己机器上练手，为一张照片再装一个对象存储不划算，就先存进 `text` 字段，并用 20MB 上限兜住。以后项目变大，把 `archive` 换成链接即可，其它逻辑不用动。

**失败不要连累对话**：打包失败（或会话已被删、连失败记录都写不进去）只记一条日志 / `failed` 记录，`createSnapshot` 内部把异常吞掉。否则一轮对话明明已经成功回复了，却会因为存档写库失败把后台流带崩。

## 6. 恢复：先拆包裹，再盖上去

`restoreSnapshot()` 的命令是：建临时目录 → `base64 -d | tar -xzf - -C /tmp/vcode-restore-*` → `cp -a 临时目录/. /workspace/` → 删临时目录。

两个"为什么不"：

- **为什么先解到 `/tmp`？** 归档是不可信的输入，先在临时目录解开、确认命令成功，再写回工作目录，避免半途失败把 `/workspace` 弄成一半新一半旧；
- **为什么不清空 `/workspace`？** 源码用的是**覆盖写**（overlay）：同名文件被照片里的版本覆盖，之后新建的文件保留。直接 `rm -rf /workspace/*` 会把用户后来加的东西一起删掉。

后端接口 `POST /api/sessions/:sessionId/versions/:versionId/restore` 还有一道门锁：项目里真有一轮在跑时返回 **423**，因为恢复会覆盖文件，不能和 AI 写文件同时进行。服务重启遗留的 `running` 不算，恢复照常放行。

## 7. 前端：存档卡片和"耗时搬家"

- `GET /api/sessions/:id` 现在把每轮的 `checkpoint` 一起返回（`src/routes/sessions.ts` 联查 `versions`）；
- `chat-panel/ChatPanel.tsx` 把耗时、状态、存档按 `conversationId` 配成一张表传给 `AssistantMessage`；
- 新增 `checkpoint/CheckpointCard.tsx`：显示"存档 / 存档失败"、耗时、文件数、失败原因，恢复按钮用 Popover 做二次确认，结果用 toast 提示；
- 6c 挂在助手消息末尾的整轮耗时**挪进了卡片**，只有没有 ready 存档的轮次（取消、失败、旧数据）才用 `createdAt/finishedAt` 兜底显示；取消显示"已取消"、失败显示"已中断"。

## 8. 涉及的文件

| 文件 | 作用 |
|---|---|
| `server/src/routes/agent.ts` | 流的消费与 HTTP 连接解耦；断开不再 abort |
| `server/src/agent/chat.ts` | 收尾顺序、耗时、只在 completed 时触发存档；`captureSnapshot` 可注入 |
| `server/src/agent/recovery.ts` | 启动时清理遗留 `running` 并杀残留 runner |
| `server/src/version/service.ts` | `createSnapshot` / `restoreSnapshot` |
| `server/src/db/schema.ts`、`drizzle/0003_*.sql` | `versions` 表与迁移 |
| `server/src/routes/sessions.ts` | 会话返回 `checkpoint`、恢复接口 + 423 门锁 |
| `web/src/hooks/useAgent.ts` | 轮询补账本、结束最终回填、停止先调取消 |
| `web/src/pages/Chat/components/checkpoint/CheckpointCard.tsx` | 存档卡片与恢复二次确认 |
| `web/src/pages/Chat/components/message/AssistantMessage.tsx` | 状态提示、耗时兜底 |
| `web/src/services/api/types.ts`、`sessionAPI.ts` | `Checkpoint` 类型、`restoreVersion()` |
| `server/test/resume.test.ts`、`version.test.ts`；`web/.../checkpoint/CheckpointCard.test.tsx` | 新增测试 |

## 9. 和源码的差异

| 源码 | v-code | 原因 |
|---|---|---|
| Redis + `resumable-stream`，`streamId` TTL 1 小时，`subscribe(lastEventId)` 补事件 | 不做 Redis / 事件序号，断线后靠 2 秒轮询账本补齐 | 单进程、先要"内容不丢"，不要额外的组件和运维 |
| `GET /api/agent/chat/:chatId/stream` 真正重连续流 | 没有这个接口，刷新后重新加载页面 | 同上；服务重启后 204 的兜底行为与轮询一致 |
| 版本文件放对象存储，表里存链接 | base64 存数据库 `text`，上限 20MB | 练手阶段少一个依赖 |
| 先建 `pending` 版本再标 `failed`；有 diff 与 `switchVersion` | 正常完成才建；只有 ready / failed，无 diff | 界面只需要"能恢复 / 不能恢复" |
| CheckpointCard 有 Diff 按钮、复制按钮 | 只有耗时、文件数、恢复 | diff 需要文件列表与差异存储，属后续步骤 |

## 10. 踩过的坑

| 坑 | 处理 |
|---|---|
| 刷新把这一轮标成 `cancelled`，6b 的轮询形同虚设 | 去掉 `res.on('close')` 里的 `abort()`，后台任务独立消费 chunks |
| 存档命令也要走 `sandbox.exec`，把测试里的假沙箱脚本顺序和 `execCalls` 下标全打乱，出现 `"undefined" is not valid JSON` | `ChatDeps.captureSnapshot` 做成可注入回调，测试替换成空实现；存档服务在 `version.test.ts` 里单独测 |
| 后台流在测试清空数据库后想写 `versions`，外键报错把整条流带崩 | `createSnapshot` 的失败分支再包一层，写不进去只打日志 |
| 旧测试断言"断开即取消"、"所有会话都变 failed" | 前者改成断言"断开不 abort、最终 completed"；后者只查新插入的 `running` 行 |
| 恢复时顺手 `rm -rf /workspace` | 先解到 `/tmp` 再 `cp -a` 覆盖，后来的文件保留 |

## 11. 常用命令

```bash
# 重建部署栈（代码改动后）
cd deploy && ./deploy.sh

# 两端测试与类型检查
cd server && pnpm test && pnpm typecheck
cd web && pnpm test && pnpm typecheck

# 看某一轮的存档信息（把 <SID> 换成项目 ID；部署栈要带密码门参数）
curl -s "http://127.0.0.1:8080/api/sessions/<SID>" | python3 -m json.tool | less
```

## 12. 验收清单（本次都实测过）

- server 82 个测试通过（1 个 e2e 按需跳过），web 29 个通过；两端 `tsc --noEmit` 与生产构建都通过。
- 重建 8080 部署栈后：`/api/health` 200，`versions` 表已由启动时的迁移建好。
- 真实模型一轮：SSE 以 `[DONE]` 结束，会话 `completed`，存档 `ready`（耗时 9.7s、1 个文件、131 字节）。
- 调恢复接口返回 `restoredFiles: 1`，进沙箱看 `hello.txt` 内容确实是那一轮写的；**运行中**恢复返回 423。
- 中途断开 SSE：立刻查是 `running` + `hasActiveStream: true`，2 秒后变成 `completed` + `ready` 存档，`second.txt` 也在沙箱里；刷新后的内容由轮询补回。
- 断开后调取消接口：`cancelled: true`，最终状态 `cancelled`、`checkpoint` 为 `null`、`hasActiveStream` 为 `false`。

## 13. 动手练习

1. 把 `useAgent.ts` 里的 `ACTIVE_STREAM_POLL_MS` 改成 500，刷新看看补内容的节奏；再想想为什么不是越快越好。
2. 在 `createSnapshot` 的 `IGNORE_DIRS` 里加一个目录，跑一轮看 `filesCount` 有没有变化。
3. 想一想：如果恢复时先 `rm -rf /workspace/*` 再解压，用户在这一轮之后新建的文件会怎样？
4. 故意让打包失败（例如把 `tar` 改成 `taar`），看界面上的"存档失败"提示，以及对话本身是否仍然正常结束。

## 小结

这一步做了三件互相咬合的事：**把流与网页连接解耦**（刷新不再打断 AI）、**让取消只走一个入口**（顺便清理服务重启留下的残局）、**给每轮正常结束的文件拍照片并能覆盖恢复**。续传用的是最朴素的"后台继续跑 + 前端补账本"，没有照搬源码的 Redis 事件流；存档也从对象存储简化成数据库字段，但过滤清单、临时目录校验、覆盖不清空这些关键做法都照着源码。下一步是第 9 步：登录（GitHub OAuth）。
