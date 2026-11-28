# 第 6a 步：对话链路（后端）

**这一步的目标**：把前面做好的零件串起来，提供真正的“聊天接口”。用户发一句话，后端在项目的沙箱里启动 AI，把 AI 的思考、工具调用和回复**实时**推给客户端，同时把整个对话存进数据库。

> 这一步的接口路径、消息格式、会话续接方式都**对齐了原项目（源码）的做法**。文中会标出“源码怎么做 / 我们怎么做 / 为什么有差异”。

用 curl 就能体验完整流程：

```bash
# 建项目、建线程
curl -X POST localhost:4000/api/projects -H 'content-type: application/json' -d '{"name":"demo"}'
curl -X POST localhost:4000/api/projects/<项目ID>/threads -H 'content-type: application/json' -d '{}'

# 发消息，-N 表示不缓冲，边收边打印
curl -N -X POST localhost:4000/api/agent/sandbox/chat -H 'content-type: application/json' \
  -d '{"sessionId":"<项目ID>","threadId":"<线程ID>","prompt":"写一个 hello.txt"}'
```

会看到一行行实时到达的数据：

```
data: {"type":"start","messageId":"30746617-...","messageMetadata":{"conversationId":"...","sessionId":"..."}}
data: {"type":"start-step"}
data: {"type":"reasoning-start","id":"m1-b0"}
data: {"type":"reasoning-delta","id":"m1-b0","delta":"用户"}
...
data: {"type":"tool-input-available","toolCallId":"...","toolName":"Write","input":{...}}
data: {"type":"tool-output-available","toolCallId":"...","output":"File created successfully ..."}
...
data: {"type":"finish","finishReason":"stop"}
data: [DONE]
```

**涉及的代码**：

| 文件 | 作用 |
|---|---|
| `server/src/routes/projects.ts` | 项目列表、新建、改名置顶、新建线程 |
| `server/src/routes/sessions.ts` | 会话详情（项目 + 线程 + 对话消息）、删除 |
| `server/src/routes/agent.ts` | 聊天接口（SSE）、取消接口 |
| `server/src/agent/chat.ts` | 一轮对话的完整流程 |
| `server/src/agent/context.ts` | 每轮开始前决定怎么续接：resume / continue / 历史拼进 prompt |
| `server/src/agent/ui-stream.ts` | 把 AgentEvent 转成 AI SDK 的 UI 消息流，并产出写库用的片段 |
| `server/src/agent/message-writer.ts` | 助手消息的增量写入（每 200ms 合并一次） |
| `server/src/session-store/` | AI 会话记录的存储：回调接口、签名 token、数据库读写 |
| `server/runner/src/session.ts` | 沙箱里的 `HttpClaudeSessionStore`，把会话记录写回后端 |
| `server/src/http.ts` | 统一的响应格式 `{code, status, data}` 和错误处理 |
| `server/drizzle/0001_chat_and_session_store.sql` | 表结构调整、新增 `claude_session_entries` 表 |

---

## 1. 接口设计

| 方法 | 路径 | 作用 |
|---|---|---|
| GET | `/api/projects?limit=&offset=` | 我的项目列表，置顶的排前面 |
| POST | `/api/projects` | 新建项目 `{name}` |
| PATCH | `/api/projects/:projectId` | 改名 `{name}`、置顶 `{pinned}` |
| POST | `/api/projects/:projectId/threads` | 新建线程 |
| GET | `/api/sessions/:sessionId?threadId=` | 进入聊天页时调用：项目信息、线程列表、当前线程的全部对话和消息 |
| DELETE | `/api/sessions/:sessionId` | 删除项目（连同沙箱） |
| POST | `/api/agent/sandbox/chat` | 发消息 `{sessionId, threadId, prompt}`，SSE 流式返回 |
| POST | `/api/conversations/:conversationId/cancel` | 取消正在运行的一轮 |

> **后续变化**：第 6b 步接前端时又对齐了源码的三处细节：聊天接口的 `threadId` 改为可选（不传时用最近的线程，传 `new` 时新建线程）；finish 块带上 `messageMetadata`（conversationId、threadId）；新建项目时保存首页的 `prompt`，`GET /api/sessions/:id` 增加返回 `prompt` 和 `initialPromptState`。详见 [第 6b 步第 6 节](06b-chat-frontend.md#6-为配合前端后端做的三处调整)。

### 为什么既有 projects 又有 sessions

这是从源码继承下来的路径。源码最早只有“会话（session）”的概念，一个 session 就是一个项目；后来才加了 projects。两套叫法并存，所以项目列表在 `/api/projects` 下，进入聊天页却调 `/api/sessions/:id`。

我们的数据库只有一张 `projects` 表，**`sessionId` 就是项目 ID**。路径保留源码的写法，是为了 6b 照搬源码前端时，接口调用不用改。

### 统一的响应格式

普通接口都返回同一种结构（和源码一致）：

```json
{ "code": 0, "status": "success", "data": { ... } }          // 成功
{ "code": 1, "status": "error", "message": "Project not found" }  // 失败
```

前端只要看 `code`，就知道成功还是失败，不用每个接口单独处理。聊天接口返回的是 SSE 流，不套这层。

### 状态码的含义

| 状态码 | 含义 | 本项目中的例子 |
|---|---|---|
| 200 | 成功 | 查询、聊天 |
| 201 | 已创建 | 新建项目、线程 |
| 400 | 请求有误 | 项目名为空、JSON 格式错误 |
| 401 | 未认证 | 会话记录回调接口的 token 无效或过期 |
| 404 | 找不到 | ID 不存在，或者不属于你 |
| 423 | 被锁定 | 项目里已经有一轮对话在运行（源码用的就是 423） |

### 为什么“不属于你”也返回 404

如果对别人的项目返回 403（无权访问），就等于告诉对方“这个 ID 的项目确实存在”，可以被用来探测。统一返回 404，外人就无法区分“不存在”和“没权限”。

### 请求校验

所有请求体都先用 zod 校验，不合法直接返回 400，并说明哪个字段有问题。这和第 1 步校验环境变量是同一个思路：**数据从外部进来的第一时间就检查**。

## 2. SSE：服务器怎么“推”数据

普通的 HTTP 请求是“问一次答一次”。但 AI 回复要好几秒甚至几分钟，不能让用户干等。

**SSE（Server-Sent Events，服务器推送事件）** 让服务器在**同一个连接上持续发送数据**：

```
客户端 ──POST /chat──> 服务器
       <── data: {...}     （0.1 秒）
       <── data: {...}     （0.2 秒）
       ...
       <── data: [DONE]    （连接结束）
```

格式非常简单：每条消息是 `data: 内容`，后面跟**两个换行**作为分隔。

```ts
res.writeHead(200, {
  'content-type': 'text/event-stream',   // 告诉客户端：这是 SSE
  'x-accel-buffering': 'no',             // 告诉 nginx 等反向代理：不要攒着，收到就转发
  'x-trace-id': traceId,                 // 这一轮的追踪 ID（和源码一致），排查问题时用
  ...
})
res.write(`data: ${JSON.stringify(chunk)}\n\n`)
```

**`x-accel-buffering: no` 为什么重要？** nginx 默认会先把响应攒起来再一起发，用户要等到 AI 全部说完才一次性看到内容，流式就白做了。

| | SSE | WebSocket |
|---|---|---|
| 方向 | 只能服务器 → 客户端 | 双向 |
| 协议 | 普通 HTTP | 单独的协议 |
| 复杂度 | 低 | 高 |

聊天场景里，用户发消息是一次普通的 POST，只有 AI 的回复需要持续推送，所以 SSE 就够了。

## 3. 为什么要转成 AI SDK 的格式

第 5 步定义了我们自己的 `AgentEvent`。但前端要用 **Vercel AI SDK** 的 `useChat` 来管理聊天，它只认自己的一套 **UI 消息流** 格式。所以后端要再做一次翻译（`ui-stream.ts`）：

| AgentEvent | UI 消息块 |
|---|---|
| （开始时） | `start`（带 conversationId 等元数据） |
| `text-delta` | `text-start` → `text-delta` … → `text-end` |
| `reasoning-delta` | `reasoning-start` → `reasoning-delta` … → `reasoning-end` |
| `tool-call` | `tool-input-available` |
| `tool-result` | `tool-output-available` 或 `tool-output-error` |
| `error` | `error` |
| `finish` | `finish` |

几个细节：

- **start / end 成对出现**：一段文字以 `text-start` 开始、`text-end` 结束，中间是若干 `text-delta`，靠 `id` 关联。
- **步骤（step）**：模型的一次回复叫一“步”。调用工具、拿到结果后，模型会开始新的一步，用 `start-step` / `finish-step` 分隔。
- **工具 part 的写法和源码一致**：前端收到后，工具会显示成 `type: 'tool-Write'`、`type: 'tool-Bash'` 这样的 part（工具名拼进类型名）。工具输出统一转成字符串。

### 两层翻译，各管各的

```
Claude SDK 消息 ──(runner 翻译)──> AgentEvent ──(后端翻译)──> AI SDK UI 消息块 ──> 前端
```

- 换 **Agent 运行时**：只改 runner 的翻译；
- 换**前端技术**：只改后端的翻译。

中间的 `AgentEvent` 保持稳定，两边都不受对方影响。

### 用官方解析器做测试

测试里直接用 AI SDK 官方的 `readUIMessageStream` 来解析我们生成的流，这其实就是前端 `useChat` 内部做的事。**用被对接方的真实代码来验证**，比自己读文档猜可靠得多：第一次写这个测试时就发现了两处理解错误（思考块带 `id`、`error` 块不会中断流）。

## 4. 一轮对话的完整流程

`chat.ts` 里的 `start` 负责一轮对话：

```
1. 开启事务：
   - 锁住项目这一行
   - 检查项目里有没有正在运行的对话（有就返回 423）
   - 新建 conversation（状态 running）
   - 插入用户消息，再插入一条“空的”助手消息
2. 确保沙箱在运行
3. 决定怎么续接上一轮（见第 5 节）
4. 启动 runner，逐个把事件转成 UI 块推给客户端；
   同时把内容片段交给写入器，每 200ms 合并进那条助手消息
5. 结束时（无论成功、失败还是取消）：
   - 把还没写的片段写完
   - 更新对话状态、错误信息、token 用量、sessionId
   - 更新线程的续接指针
```

### 为什么先存用户消息和空的助手消息

- **用户消息**在启动 AI 之前就存好。即使后面沙箱启动失败、网关超时，用户说过的话也不会丢。
- **空的助手消息**先占好位置，运行过程中往里面增量写内容（源码就是这么做的）。这样后端中途崩溃时，已经输出的内容也已经在数据库里了。如果一个字都没输出（比如沙箱没起来），结束时会把这条空消息删掉。

### 增量写入：合并规则

AI 输出的是很多小片段：一个字、一段思考、一次工具调用、一个工具结果。写入器（`message-writer.ts`）先在内存里攒着，停顿 200ms 后，**读出数据库里的 parts → 合并 → 写回**。合并规则照搬源码：

| 新片段 | 怎么合并 |
|---|---|
| 文字 | 找到最后一个**同 id** 的文字 part，把字接在后面 |
| 思考 | 从后往前找思考 part，遇到文字或工具就停；找到就接在后面 |
| 工具调用 | 追加一个新 part（state 为 `input-available`） |
| 工具结果 | 找到同一个 `toolCallId` 的调用 part，更新它的 state 和 output |

写入是**串行**的：上一次写完才开始下一次，避免两次“读出—写回”交叉导致内容丢失。

### 事务

**事务**把几步操作打包，要么**全部成功**，要么**全部不生效**。比如第 1 步要建对话、插两条消息、更新线程，如果中间失败，不会留下“有对话没消息”的半成品。

### 防止同一个项目同时跑两轮

一个项目只有一个沙箱。两轮对话同时跑，两个 AI 会在同一个目录里互相改文件。所以**整个项目同一时间只能跑一轮**，即使是不同的线程（源码也是按项目锁的）。

最直接的写法是“先查有没有 running 的对话，没有再新建”。但两个请求**同时**到达时，可能都查到“没有”，然后都去新建。这叫**竞态条件**。

解决办法是在事务里先**锁住**项目这一行：

```ts
await tx.select().from(projects).where(eq(projects.id, projectId)).for('update')
```

`for update` 是**行锁**：第二个请求执行到这里会停下来等，直到第一个请求的事务结束。等它继续执行时，已经能查到第一个请求新建的 running 对话，于是返回 423。

**服务重启留下的“僵尸”记录**：如果后端在对话运行中被重启，数据库里会留下一条永远是 running 的记录，项目就再也发不了消息了。所以后端在内存里记着“本进程正在跑哪些对话”，数据库里是 running、内存里却没有的，就是重启前留下的，标记为失败后放行。

### 取消

两种取消方式，效果一样：

- 用户关掉页面，连接断开：`res.on('close')` 触发；
- 调用 `POST /api/conversations/:id/cancel`（以后前端的“停止”按钮用它）。

取消会一路传下去：`runAgent` → 沙箱的 `exec` → 按进程组结束 runner（第 4 步做的）。对话状态最终记为 `cancelled`。

### 出错也要好好结束

| 情况 | 结果 |
|---|---|
| 模型网关报错 | runner 输出 error，状态记为 `failed`，已经输出的半句话保留 |
| 沙箱启动失败 | 后端捕获异常，转成 error 发给客户端，状态记为 `failed` |
| runner 崩溃 | `runAgent` 补发 error + finish（第 5 步做的） |
| 客户端断开 / 调用取消接口 | 状态记为 `cancelled` |

## 5. 多轮对话：AI 怎么记住上一轮

### 三份“记录”，各管一件事

| 记录 | 给谁看 | 存在哪 | 解决什么问题 |
|---|---|---|---|
| 界面上的消息 | 用户 | `messages` 表 | 刷新页面，聊天记录还在 |
| AI 的会话记录（transcript） | 模型 | `claude_session_entries` 表 | 发第二句时，AI 知道第一句说过什么 |
| 正在输出的流 | 浏览器 | （第 8 步做） | 输出到一半刷新页面，能接着显示 |

本节讲的是第二份。

**为什么界面消息不够？** 界面消息只有用户看得到的内容。模型需要的是完整上下文：每次工具调用的原始参数和完整结果、思考签名、系统消息等等。Claude Code 把这些写在沙箱里的一个文件（`~/.claude/projects/-workspace/<sessionId>.jsonl`）中，下一轮靠这个文件“回忆”。沙箱一销毁，文件没了，AI 就“失忆”了。

而第 4 步的设计原则是：**沙箱随时可能消失**。

### 解决：SDK 的 sessionStore 扩展点

Claude Agent SDK 官方提供了一个扩展点：`query()` 的 `sessionStore` 选项。传入一个实现了 `append / load` 等方法的对象后：

- **运行中**：SDK 每写一条会话记录到本地文件，就会**约每 100ms 批量**调用一次 `append()`，把新增的记录交给你；
- **开始前**：SDK 调用 `load()` 取回历史记录，写成临时文件，再从那里 resume。

源码的 runner 里实现了一个 `HttpClaudeSessionStore`：每个方法都发一个 HTTP 请求给后端，后端存进 `claude_session_entries` 表。我们照搬了这个做法：

```
沙箱里的 runner
  query({ options: { sessionStore: new HttpClaudeSessionStore(...), resume: sessionId } })
     │  load / append / list-subkeys / list-sessions / delete
     ▼  HTTP POST，请求头带签名 token
后端 /api/agent/sandbox/claude-session-store/{动作}
     │  校验 token → 得到“只能读写哪个项目的哪个线程”
     ▼
claude_session_entries 表：一行一条记录
```

### 沙箱怎么找到后端

沙箱是本机的 Docker 容器，后端跑在宿主机的 4000 端口。容器里的 `localhost` 指的是容器自己，访问不到宿主机。

做法是创建容器时加一条配置：

```ts
ExtraHosts: ['host.docker.internal:host-gateway']
```

意思是在容器里，`host.docker.internal` 这个名字指向宿主机。runner 收到的回调地址就是 `http://host.docker.internal:4000/api/agent/sandbox/claude-session-store`。地址可以用环境变量 `SANDBOX_CALLBACK_BASE_URL` 修改，部署到线上时改成线上地址即可。

### token：只给最小权限

沙箱里跑的是 AI 生成和执行的任意代码，不能把平台密钥交给它。后端每轮签发一个 token，格式和源码一致：

```
v1.<base64url(内容)>.<签名>
内容：{ version, projectId, threadId, userId, exp(12 小时后过期), nonce }
签名：HMAC-SHA256(内容, SESSION_STORE_TOKEN_SECRET)
```

- **HMAC 签名**：用只有后端知道的密钥对内容算出一段“指纹”。runner 如果改了内容里的 threadId，指纹就对不上，后端拒绝。
- **作用域由 token 决定**：所有查询都带上 token 里的项目和线程，runner 无法读写别的线程的记录。
- **定长比较**：比较签名时用 `timingSafeEqual`，避免攻击者通过响应快慢逐字节猜出签名。

### claude_session_entries 表

```
id                  自增主键，决定记录顺序
project_id, thread_id   作用域（来自 token）
claude_project_key, claude_session_id, claude_subpath   SDK 给的 key
entry_uuid          记录自带的 uuid
entry               记录本身（JSONB）
```

**去重**：SDK 的 `append` 失败会重试，同一批记录可能被发两次。表上有一个“部分唯一索引”：在同一个会话里，`entry_uuid` 不为空时不能重复。插入时用 `on conflict do nothing`，重复的直接忽略。没有 uuid 的记录（比如标题）不去重。

### 每轮开始前：怎么续接

后端先查两件事：线程上有没有**续接指针**（`threads.provider_thread_id`，上一轮的 sessionId），以及数据库里有没有这个线程的**主会话记录**。然后按下表决定（逻辑与源码一致，见 `context.ts`）：

| 有续接指针 | 有会话记录 | 做法 |
|---|---|---|
| 有 | 有 | **resume**：按 sessionId 续接 |
| 无 | 有 | **continue**：接着最近一次会话 |
| — | 无，但线程里聊过 | **历史兜底**：把之前的消息拼成文字放进 prompt |
| — | 无，第一轮 | 直接开始 |

历史兜底拼出来的 prompt 长这样：

```
<conversation_history>
[USER]
第一句
[ASSISTANT]
好的
[Tool Call] Bash({"command":"ls"})
</conversation_history>
<current_user_request>
第二句
</current_user_request>
```

最多保留最近 20 轮、6 万字符，思考内容不放进去（和源码一致）。

**resume 失败自动降级**：如果 resume 一开始就报“找不到会话”之类的错（还没输出任何内容），后端不把错误发给用户，而是清掉续接指针，改用历史兜底**再试一次**。用户只会看到正常的回复。

每轮结束时，把这一轮的 sessionId 存到线程的续接指针上，下一轮就能 resume。

### 实测

1. 第一轮让 AI 用 Bash 执行 `sleep 6`，再写下 `secret.txt`，内容“蓝色鲸鱼”；
2. 运行期间查数据库：助手消息里已经有了思考和工具调用（增量写入生效）；结束时会话记录有 26 条；
3. `docker rm -f` 删掉整个沙箱；
4. 第二轮问“我让你写进 secret.txt 的是什么？不要读文件”，后端自动重建沙箱，AI 回答“蓝色鲸鱼”。两轮的 sessionId 相同，说明是真正的 resume，没有走降级。

**一个观察**：运行期间 `claude_session_entries` 一直是 0，结束时才一下子出现 26 条。原因是 SDK 内部的批处理器：攒够 500 条或 1MB 才主动发送，否则等这一轮结束时统一发。所以短对话里，会话记录实际上是一轮结束时才写进来的；长任务（记录超过 500 条）才会在中途分批写入。界面消息的增量写入不受影响。

## 6. 临时的“本地用户”

接口需要知道“当前是谁”，才能只返回他自己的项目。登录要到第 9 步才做，在那之前用一个中间件把所有请求都当作同一个本地用户：

```ts
app.use('/api', localUser(db))   // 之后的路由里可以用 req.userId
```

会话记录回调接口挂在这个中间件**前面**：它的调用方是沙箱，身份完全由 token 决定。

## 7. 测试

| 测试文件 | 内容 |
|---|---|
| `test/chat.test.ts` | 接口测试（假沙箱）：响应格式、分页置顶、增量写入、三种续接方式、降级重试、423、僵尸记录、断开和取消接口 |
| `test/session-store.test.ts` | token 的签发与校验（篡改、换密钥、过期），回调接口的读写、去重、子记录、作用域隔离 |
| `test/context.test.ts` | 续接决策表、降级判断、历史裁剪与拼接 |
| `test/ui-stream.test.ts` | 翻译器（用 AI SDK 官方解析器验证）和合并规则 |
| `runner/src/session.test.ts` | `HttpClaudeSessionStore` 的请求地址、请求头、错误处理，以及 resume/continue 参数 |
| `test/agent.e2e.test.ts` | 真实调用模型：经过接口、真沙箱、真回调，删沙箱后第二轮仍记得第一轮 |

**假沙箱**（`test/helpers.ts`）按预设脚本输出 runner 的事件，可以模拟“resume 报错后重试成功”“每个事件间隔 300 毫秒”等在真实环境里很难稳定复现的情况。

## 8. 常用命令

| 命令 | 作用 |
|---|---|
| `pnpm db:migrate` | 执行新的迁移 |
| `pnpm sandbox:build` | runner 有改动，需要重新构建镜像 |
| `RUN_LLM_TESTS=1 ./node_modules/.bin/vitest run test/agent.e2e.test.ts` | 真实端到端测试（会产生费用） |
| `docker exec vcode-postgres psql -U vcode -d vcode -c "select status, agent_session_id, error from conversations"` | 查看对话状态 |
| `docker exec vcode-postgres psql -U vcode -d vcode -c "select claude_session_id, count(*) from claude_session_entries group by 1"` | 查看会话记录条数 |

## 9. 动手练习

1. 按本文开头的 curl 命令走一遍完整流程，观察 SSE 数据的到达节奏。
2. 发第一句让 AI 记住一个词，用 `docker rm -f vcode-sbx-<项目ID>` 删掉沙箱，再发第二句问它，验证会话记录能恢复。
3. 发一条耗时较长的消息（比如“用 Bash 执行 sleep 30”），趁它运行时：
   - 在另一个终端往**同一个项目的另一个线程**发一条，观察 423 响应；
   - 反复查询 `messages` 表里那条助手消息的 parts，看它是怎么一点点变长的。
4. 运行中调用 `POST /api/conversations/<对话ID>/cancel`（对话 ID 在响应头 `x-conversation-id` 里），然后查看对话状态。
5. 删掉某个线程在 `claude_session_entries` 里的全部记录，再发一条消息问上一轮的内容。对照第 5 节的决策表想一想：这一轮走的是哪种续接方式？AI 还能答出来吗？为什么？

## 小结

| 概念 | 一句话 |
|---|---|
| 接口与源码对齐 | 路径和响应格式照搬，前端照搬时不用改调用 |
| 404 代替 403 | 不暴露别人的资源是否存在 |
| SSE | 服务器在同一个连接上持续推送数据，格式是 `data: ...\n\n` |
| UI 消息流 | AI SDK 规定的流式格式，前端 `useChat` 只认它 |
| 两层翻译 | 运行时变化只影响 runner，前端变化只影响后端 |
| 增量写入 | 先建空消息，每 200ms 合并一次，崩溃也不丢已输出内容 |
| 竞态条件与行锁 | 同时到达的请求可能都通过检查；`for update` 让它们排队 |
| 三份记录 | 界面消息、AI 会话记录、正在输出的流，各管一件事 |
| sessionStore | SDK 官方扩展点：运行中 append，开始前 load |
| HMAC token | 只给沙箱最小权限，内容被改动就校验不过 |
| 续接决策 | resume → continue → 历史兜底，resume 失败自动降级重试 |
