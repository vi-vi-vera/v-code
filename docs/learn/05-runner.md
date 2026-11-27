# 第 5 步：runner（在沙箱里运行 AI）

**这一步的目标**：让 AI 真正在沙箱里干活。后端把一句提示词交给沙箱里的 runner 进程，runner 调用大模型，模型决定写文件、执行命令，执行结果再交回模型……整个过程以“事件”的形式一条条流回后端。

最后的效果（`pnpm agent:try` 的真实输出）：

```
[思考] The user wants me to write a Node script count.js that prints 1 to 5 ...
[调用工具] Write {"file_path":"/workspace/count.js","content":"for (let i = 1; i <= 5; i++) {...}"}
[工具结果] File created successfully at: /workspace/count.js
[调用工具] Bash {"command":"node /workspace/count.js"}
[工具结果] 1 2 3 4 5
[回复] 脚本 count.js 已用 Node 成功运行，依次打印出了 1 到 5。
[usage] {"inputTokens":10438,"outputTokens":165,"cacheReadTokens":19968}
[finish] {"reason":"stop"}
```

**涉及的代码**：

| 文件 | 作用 |
|---|---|
| `server/src/agent-event.ts` | runner 和后端之间的“通信协议”：事件类型定义 |
| `server/runner/src/main.ts` | runner 入口：读请求 → 调用 SDK → 输出事件 |
| `server/runner/src/translate.ts` | 把 SDK 的消息翻译成我们自己的事件 |
| `server/src/agent/run-agent.ts` | 后端这一侧：在沙箱里启动 runner，解析它的输出 |
| `server/docker/sandbox.Dockerfile` | 把 runner 打包进沙箱镜像 |
| `server/scripts/agent-try.ts` | 手动体验脚本 |
| `docs/model-gateway-research.md` | 模型网关选型调研 |

---

## 1. Agent 是怎么工作的

普通的聊天机器人只会**说**。Agent 还会**做**：它能调用工具（读写文件、执行命令），看到结果后再决定下一步。

```
用户：写一个打印 1 到 5 的脚本并运行
  │
  ▼
模型思考 → 决定调用 Write 工具（写 count.js）
  │
  ▼
SDK 执行 Write，把结果“文件已创建”交回模型
  │
  ▼
模型思考 → 决定调用 Bash 工具（node count.js）
  │
  ▼
SDK 执行 Bash，把输出“1 2 3 4 5”交回模型
  │
  ▼
模型思考 → 任务完成，用文字回复用户
```

这个“**思考 → 调用工具 → 看结果 → 再思考**”的循环叫 **Agent 循环**。模型本身不会执行任何东西，它只是输出“我想调用某某工具，参数是……”，真正执行工具的是 SDK（具体是谁，见第 3 节）。

**Claude Agent SDK** 帮我们实现了这个循环，并内置了常用工具：Read（读文件）、Write（写文件）、Edit（改文件）、Bash（执行命令）、Grep（搜索）等。我们调用它的 `query()` 函数就行。

## 2. 为什么 runner 要跑在沙箱里

SDK 执行工具的地方，就是 runner 进程所在的地方。

| runner 跑在哪 | AI 执行 `rm -rf /` 会怎样 |
|---|---|
| 后端进程里 | 删的是服务器上的文件 |
| 沙箱容器里 | 删的是这个容器里的文件，删坏了重建就行 |

所以 runner 必须跑在沙箱里。后端只负责“递话”和“收结果”。

```
后端 (server)                         沙箱容器
┌──────────────┐  docker exec       ┌────────────────────────────┐
│ runAgent()   │ ─────────────────> │ node runner.mjs            │
│              │  stdin: 请求 JSON   │   └─ query() ── 网关 ── 模型 │
│              │ <───────────────── │   └─ 执行工具（/workspace）  │
│              │  stdout: 事件 JSON  │                            │
└──────────────┘  一行一个           └────────────────────────────┘
```

## 3. 工具到底是谁执行的

第 1 节说“真正执行工具的是 SDK”，这里说得更准确一些。

### 实际的进程树

在沙箱里让 AI 执行 `sleep 8; echo ok`，趁它运行时用 `ps -eo pid,ppid,rss,args --forest` 抓到的进程树：

```
PID  PPID  内存    进程
  9     0   85MB  node runner.mjs                    ← 我们的 runner
 21     9  205MB  └─ claude（SDK 自带的 Claude Code）  ← Agent 循环和工具调度都在这里
 78    21    3MB     └─ /bin/bash -c ...              ← Bash 工具启动的 shell
 79    78    1MB        └─ sleep 8                    ← AI 要执行的命令
```

可以看到，`query()` 并没有在 runner 进程里跑循环，而是**启动了一个 `claude` 子进程**（就是第 8 节提到的那个 384MB 的程序）。“思考 → 调工具 → 看结果”的循环在它里面完成，runner 只负责传参数、收消息。

所以分工是：

| 角色 | 做什么 |
|---|---|
| 模型 | **决定**调用哪个工具、传什么参数。它只输出一段“我要调 X”的文字，自己不执行任何东西 |
| claude 进程 | **调度**：收到模型的调用请求，交给对应的执行者，再把结果送回模型 |
| 执行者 | **真正干活**：取决于是哪一类工具，见下表 |

### 三类工具

| 工具类型 | 例子 | 谁执行 | 在哪执行 |
|---|---|---|---|
| 内置工具 | Read、Write、Edit、Bash、Grep | claude 进程自己 | 沙箱里 |
| 自定义工具 | 平台自己写的工具，比如“通知预览已就绪” | runner 里我们写的函数（claude 回调 runner） | 沙箱里，runner 进程内 |
| 第三方 MCP 工具 | GitHub、数据库、浏览器自动化等 | MCP 服务器 | 看接入方式，见下文 |

### MCP 是什么

**MCP（Model Context Protocol）** 是一个“给 AI 接工具”的通用标准。任何人都可以按这个标准写一个 **MCP 服务器**，对外声明“我提供这些工具”；claude 进程作为 **MCP 客户端**连上去，就能把这些工具也交给模型使用。

类比 USB：电脑只要支持 USB 接口，任何厂商的 USB 设备插上就能用，不用为每个设备单独适配。

### MCP 服务器的 4 种接入方式

通过 `query()` 的 `mcpServers` 选项配置：

| 类型 | 服务器是什么 | 在哪执行 | 典型场景 |
|---|---|---|---|
| `stdio` | claude 启动的一个子进程，例如 `npx some-mcp-server` | 沙箱里 | 大部分开源 MCP：文件系统、浏览器自动化等 |
| `http` / `sse` | 一个远程网址 | 远程服务器上 | GitHub 官方 MCP、各类 SaaS 服务 |
| `sdk` | runner 代码里用 `createSdkMcpServer()` 和 `tool()` 定义 | runner 进程内 | 平台自己的工具（上表的“自定义工具”就是这种） |

合起来是这样：

```
沙箱容器
┌───────────────────────────────────────────────────────┐
│ runner.mjs                                            │
│  ├─ sdk 类型 MCP：平台自定义工具（函数在这里执行）         │
│  └─ claude 进程（Agent 循环）                           │
│       ├─ 内置工具：Bash / Write / Read …（自己执行）      │
│       ├─ stdio 类型 MCP：子进程，例如 npx xxx-mcp         │
│       └─ http 类型 MCP ──────────────────────────────────┼──> 远程 MCP 服务器
└───────────────────────────────────────────────────────┘
```

### 对平台设计的影响

1. **安全边界基本不变。** 除了远程 MCP，所有工具都在沙箱里执行，搞坏的只是容器。远程 MCP 由对方服务器执行，它能做什么取决于你给它的权限，比如 GitHub token 的范围。

2. **需要“回到后端”的工具怎么做？** 有些事只有后端能做，比如部署网站、更新数据库里的状态、通知前端刷新预览。而 runner 拿不到数据库和平台密钥。常见做法有两种：
   - **借用事件通道**：工具函数往 stdout 输出一个新类型的事件，后端收到后去执行。这种做法最简单，复用了现有的 stdin/stdout 协议。
   - **回调后端接口**：给 runner 一个权限很小、短时间有效的令牌，工具函数用它调用后端的 HTTP 接口。

3. **第三方 MCP 的密钥也会进沙箱。** `stdio` 类型的 MCP 常常需要 token（比如 GitHub token），这些 token 会出现在沙箱里，AI 执行的命令理论上能读到。这和第 7 节说的模型 key 是同一类问题，面向多用户时需要统一处理。

4. **沙箱需要网络。** `stdio` 类型的 MCP 常用 `npx` 现场下载，需要能访问 npm；`http` 类型需要能访问对应的网址。

> MCP 和平台自定义工具不在当前步骤范围内，路线图里放在“之后”的 MCP/Skill 一项。

## 4. 通信协议：stdin 进，stdout 出

runner 和后端是两个独立的进程，而且在不同的“机器”（容器）里，它们怎么说话？用最朴素的方式：**标准输入和标准输出**。

### 请求：通过 stdin 传入

```ts
type AgentRunInput = {
  prompt: string       // 用户说的话
  model: string        // 用哪个模型
  resumeState?: unknown  // 续接上一轮对话用的状态（第 8 步用）
}
```

后端把它转成一行 JSON，写进 runner 的标准输入。

**为什么不放在命令行参数里？**
- 提示词可能很长，命令行参数有长度限制；
- 命令行参数会出现在进程列表里（`ps` 能看到），不适合放敏感内容；
- 不用操心引号、换行这些特殊字符的转义。

为此，第 4 步的沙箱接口新增了一个 `stdin` 选项。

### 事件：通过 stdout 输出，一行一个

runner 每产生一个事件，就往标准输出写一行 JSON。这种格式叫 **JSON Lines（JSONL）**：

```
{"type":"resume-state","state":{"sessionId":"0bc1d4e8-..."}}
{"type":"reasoning-delta","id":"m1-b0","delta":"The user wants"}
{"type":"tool-call","toolCallId":"tu_1","toolName":"Write","input":{...}}
{"type":"tool-result","toolCallId":"tu_1","output":"File created...","isError":false}
{"type":"text-delta","id":"m3-b1","delta":"脚本"}
{"type":"usage","inputTokens":10438,"outputTokens":165,"cacheReadTokens":19968}
{"type":"finish","reason":"stop"}
```

为什么用 JSON Lines：每一行都是一个完整的 JSON，收到一行就能立刻解析一行，天然适合流式传输。

### 事件类型

| 事件 | 含义 |
|---|---|
| `text-delta` | 回复文字的一小段（逐字流式） |
| `reasoning-delta` | 思考过程的一小段 |
| `tool-call` | 模型要调用工具：工具名 + 参数 |
| `tool-result` | 工具执行结果，用 `toolCallId` 和调用对应起来 |
| `usage` | 本轮消耗的 token 数，用于统计费用 |
| `resume-state` | 续接对话需要的状态，后端原样保存 |
| `error` | 出错信息 |
| `finish` | 结束，`stop` 正常完成，`error` 出错 |

> **后续变化**：第 6a 步对齐原项目的会话续接方式后，`resume-state` 换成了 `session`（只带 sessionId），输入里的 `resumeState` 换成了 `sessionStore`、`resumeSessionId`、`continueSession`。会话记录改由 SDK 在运行中通过 HTTP 写回后端。详见 [第 6a 步第 5 节](06a-chat-backend.md#5-多轮对话ai-怎么记住上一轮)。

这个协议定义在 `server/src/agent-event.ts`，runner 和后端**共用同一个文件**，保证两边理解一致。

## 5. 为什么要自己定义事件，而不直接用 SDK 的消息

SDK 输出的消息类型有 40 多种，结构复杂，而且是 Claude 专属的。如果后端和前端直接依赖它们：
- 换一个 Agent 运行时（比如计划里提到的 opencode），前后端全都要改；
- 很多消息我们根本用不到。

所以 runner 里加了一层**翻译**（`translate.ts`），把 SDK 的消息翻译成我们自己定义的 8 种事件。以后换运行时，只需要再写一个翻译器，后端和前端都不用动。这和第 4 步“沙箱接口与实现分离”是同一个思路。

### 翻译时的几个细节

**流式文字从哪来？** 开启 `includePartialMessages: true` 后，SDK 会把模型的原始流式事件（`stream_event`）也转发出来，我们从中取出 `text_delta` 和 `thinking_delta`，做到逐字输出。

**一段文字的 id 怎么定？** 模型的一次回复包含多个“内容块”（思考块、文字块、工具调用块），每个块有一个序号 `index`。我们用 `m{第几条消息}-b{块序号}` 作为 id，前端靠它把属于同一块的增量拼在一起。

**工具调用为什么不从流里取？** 流式事件里，工具参数是一小段一小段到达的 JSON 片段，拼完之前不完整。SDK 在一条消息结束后会给出完整的 `assistant` 消息，从那里取参数最省事也最可靠。

**工具结果为什么在 `user` 消息里？** 在 Anthropic 协议里，工具的执行结果是以“用户”的身份发回给模型的。所以翻译器要从 `user` 消息里找 `tool_result`。

## 6. 后端这一侧：runAgent

```ts
for await (const event of runAgent({ sandbox, projectId, input, gateway })) {
  // 逐个拿到事件
}
```

它做了三件事：

**1. 启动 runner**：调用沙箱的 `exec`，命令是 `exec node /opt/vcode-runner/dist/runner.mjs`，请求通过 `stdin` 传入，网关地址和 key 通过 `env` 传入。

**2. 拼接并解析输出**：stdout 是按“块”到达的，一块可能只有半行，也可能有好几行：

```
第 1 块：{"type":"text-delta","id":"a","de
第 2 块：lta":"你"}\n{"type":"text-delta","id":"a","delta":"好"}\n{"type":"fin
第 3 块：ish","reason":"stop"}
```

所以要用一个缓冲区：数据先追加进去，每遇到一个换行符就切出完整的一行去解析，剩下的半行留着等下一块。不是 JSON 的行（比如某个库直接打印的日志）会被忽略。

**3. 保证一定有结尾**：runner 可能崩溃、被取消、被内存超限杀掉，这时它来不及输出 `finish`。`runAgent` 会检查：如果到最后都没收到 `finish`，就自己补一个 `error` 和 `finish`。这样调用方永远能拿到明确的结束信号，不会一直等下去。

## 7. 密钥怎么传、为什么这样传

模型网关的 key 是敏感信息。我们的做法：

```ts
sandbox.exec(projectId, 'exec node runner.mjs', {
  env: { ANTHROPIC_BASE_URL: ..., ANTHROPIC_AUTH_TOKEN: ... },  // 只给这一次执行
  stdin: JSON.stringify(input),
})
```

- key **只出现在这一次 runner 进程的环境变量里**。runner 结束，环境变量也跟着消失。
- **不写进容器配置**：创建容器时不传 key，所以 `docker inspect` 看不到，容器里的其他进程也拿不到。
- **不写进文件、不出现在命令行**。

端到端测试专门检查了这一点：任务结束后，在容器里执行 `env`、读取主进程的环境、在工作目录里搜索 key，都找不到。

> 局限：runner 运行期间，AI 执行的 Bash 命令是 runner 的子进程，理论上能读到这个环境变量。现阶段只有你自己用，问题不大；以后要面向多个用户时，需要在后端加一层代理，让沙箱里根本拿不到真实的 key。

## 8. 打包 runner 进镜像

runner 有自己的 `package.json`（依赖 Claude Agent SDK），放在 `server/runner/` 下，和后端的依赖分开。

### 用 esbuild 打包

```bash
esbuild src/main.ts --bundle --platform=node --format=esm --packages=external --outfile=dist/runner.mjs
```

- **`--bundle`**：把 `main.ts`、`translate.ts` 和 `../../src/agent-event.ts` 合并成一个文件，同时完成 TypeScript 到 JavaScript 的转换。
- **`--packages=external`**：第三方依赖（SDK）不合并进来，运行时从 `node_modules` 加载。

打包后只有 4.7KB。

### 多阶段构建

```dockerfile
# 第一阶段：编译 runner，只保留运行时依赖
FROM node:22-bookworm-slim AS runner-build
...
RUN cd runner && pnpm build && pnpm prune --prod

# 第二阶段：真正的沙箱镜像，只拷贝编译结果
FROM node:22-bookworm-slim
COPY --from=runner-build /build/runner/dist /opt/vcode-runner/dist
COPY --from=runner-build /build/runner/node_modules /opt/vcode-runner/node_modules
```

**多阶段构建**的好处：第一阶段装的 TypeScript、esbuild 这些编译工具，不会进入最终镜像。

**runner 放在 `/opt`，用户代码在 `/workspace`**：两者分开，AI 改项目文件不会碰到 runner。

### 镜像为什么变大了

镜像从 324MB 涨到了 772MB，其中 384MB 是 SDK 自带的 `claude` 程序（Claude Code 的完整可执行文件）。SDK 的 `query()` 实际上是启动这个程序来干活。这是使用 Claude Agent SDK 的固定成本。

### .dockerignore：别把密钥打进镜像

为了能拷贝 `src/agent-event.ts`，构建上下文从 `server/docker/` 扩大到了 `server/`。而 `server/.env` 里有密钥！

`.dockerignore` 采用“**先全部排除，再逐个放行**”的写法：

```
*
!runner/package.json
!runner/pnpm-lock.yaml
!runner/src
!src/agent-event.ts
```

构建后在镜像里搜索确认过，没有 `.env` 文件。

## 9. 踩过的坑

**1. 不能用 root 跳过权限确认。** 在宿主机上（以 root 身份）直接跑 SDK 时报错：`--dangerously-skip-permissions cannot be used with root/sudo privileges`。SDK 出于安全考虑，禁止 root 用户跳过权限确认。我们的沙箱本来就用普通用户 `node` 运行，所以在沙箱里没有这个问题。这也说明了第 4 步坚持不用 root 是对的。

**2. 网关地址要配到“根”上。** 一开始填的是 `.../openapi/v1/chat/completions`（OpenAI 格式的完整接口地址）。SDK 需要的是一个**前缀**，它会自己拼上 `/v1/messages`。用 curl 逐个试探后，确认正确的前缀是 `.../openapi`。

**3. 镜像构建时 pnpm 版本不一致。** Docker 里 `corepack` 自动下载了最新的 pnpm 12，它有一条新的安全策略：拒绝安装发布不满 24 小时的包，结果锁文件里一个刚发布的依赖被拦下了。解决办法是在 `runner/package.json` 里用 `packageManager` 字段锁定 pnpm 版本，让本机和镜像用同一个版本。

**4. 测试不要假设模型的具体行为。** 端到端测试最初断言“模型会用 Write 工具写文件”，结果模型选择了用 Bash 的 `echo > 文件` 来完成。两种做法都对。测试应该检查**结果**（文件内容对不对、每次工具调用都有结果），而不是**过程**（具体用了哪个工具）。

## 10. 测试

| 测试 | 位置 | 说明 |
|---|---|---|
| 翻译器 | `runner/src/translate.test.ts` | 6 个，用构造的 SDK 消息验证翻译结果 |
| 协议解析 | `test/agent-event.test.ts` | JSON 行解析，噪音行被忽略 |
| runAgent | `test/run-agent.test.ts` | 用**假沙箱**验证：请求走 stdin、key 走 env、半行拼接、runner 崩溃时补 finish、取消 |
| stdin | `test/sandbox.docker.test.ts` | 新增：20 万字节的输入、中文输入 |
| 端到端 | `test/agent.e2e.test.ts` | **真实调用模型**，默认跳过 |

**为什么端到端测试默认跳过？** 它会真的调用模型、产生费用，而且依赖网络和外部服务，结果不完全稳定。日常改代码时跑其他测试就够了，需要时手动开启：

```bash
RUN_LLM_TESTS=1 ./node_modules/.bin/vitest run test/agent.e2e.test.ts
```

**假沙箱**：`run-agent.test.ts` 里写了一个实现了 `SandboxProvider` 接口的假对象，按预设吐出数据。这样不需要 Docker、不需要模型，就能精确地测试“半行拼接”“runner 崩溃”这类很难在真实环境里复现的情况。这正是接口和实现分离带来的好处。

## 11. 常用命令

在 `server/` 目录下执行：

| 命令 | 作用 |
|---|---|
| `pnpm sandbox:build` | 构建沙箱镜像（包含 runner） |
| `pnpm agent:try "你的提示词"` | 在临时沙箱里让 AI 执行一次，打印全过程，结束后删除沙箱 |
| `cd runner && pnpm test` | 运行翻译器测试 |
| `RUN_LLM_TESTS=1 ./node_modules/.bin/vitest run test/agent.e2e.test.ts` | 运行端到端测试（会产生费用） |

## 12. 动手练习

1. 执行 `pnpm agent:try "用 node 写一个打印 1 到 5 的脚本并运行它"`，对照本文第 1 节的 Agent 循环图，看看每一步对应输出里的哪一行。
2. 试一个会出错的任务，比如 `pnpm agent:try "运行 python3 --version"`（沙箱里没装 Python），观察 `tool-result` 里的 `isError` 和模型怎么应对。
3. 在 `server/.env` 里把 `ANTHROPIC_AUTH_TOKEN` 改错，再执行一次，看最后输出的 `error` 和 `finish` 事件。
4. 阅读 `runner/src/translate.test.ts`，看懂每个测试在验证翻译的哪一种情况。
5. 让 AI 执行一个耗时的命令（比如 `pnpm agent:try "用 Bash 工具执行 sleep 20; echo ok"`），在它运行期间另开一个终端，用 `docker ps` 找到 `vcode-sbx-try-` 开头的容器，执行 `docker exec <容器名> ps -eo pid,ppid,args --forest`，亲眼看看第 3 节里的进程树。

## 小结

| 概念 | 一句话 |
|---|---|
| Agent 循环 | 思考 → 调用工具 → 看结果 → 再思考，直到完成 |
| runner | 跑在沙箱里的 AI 进程，工具在沙箱里执行 |
| 工具由谁执行 | 模型决定调用，claude 子进程负责调度；内置工具它自己执行，自定义工具回调 runner，MCP 工具交给 MCP 服务器 |
| MCP | 给 AI 接工具的通用标准；stdio 类型跑在沙箱里，http 类型跑在远程，sdk 类型跑在 runner 进程内 |
| stdin / stdout | 最朴素的进程间通信：请求从输入进，事件从输出出 |
| JSON Lines | 一行一个 JSON，适合流式传输 |
| 事件翻译层 | 把 SDK 专属的消息翻译成我们自己的事件，换运行时不影响前后端 |
| 缓冲区拼行 | 数据按块到达，攒到换行符再解析 |
| 保证有结尾 | runner 异常退出时，后端补发 finish |
| 密钥只进进程环境 | 不进容器配置、不进文件、不进命令行 |
| 多阶段构建 | 编译工具留在第一阶段，最终镜像只有运行需要的东西 |
| .dockerignore | 先全部排除再放行，防止密钥进镜像 |
| 模型网关 | 只要支持 Anthropic 协议，改 3 个环境变量就能切换 |
