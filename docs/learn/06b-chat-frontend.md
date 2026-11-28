# 第 6b 步：对话链路（前端聊天页）

**这一步的目标**：做出能真正用的网页。在首页输入一句话，自动建项目、跳到聊天页、发出第一条消息；AI 的回复逐字出现；可以随时停止；刷新页面后历史还在；可以开新对话、切换历史对话；项目可以置顶、改名、删除。

> 和 6a 一样，这一步的页面结构、请求字段、交互规则都**对齐了原项目（源码）前端的做法**。文中会标出“源码怎么做 / 我们怎么做 / 为什么有差异”。

**怎么体验**：

```bash
# 后端和前端都要在运行（见根 README 的“启动”）
# 浏览器打开 http://<机器 IP>:5173
```

1. 首页输入“做一个待办清单网页”，按 Enter；
2. 页面跳到 `/code/<项目ID>`，第一条消息自动发出，AI 的回复逐字出现；
3. 回复过程中按停止按钮可以中断；
4. 刷新页面，对话还在；
5. 点“新对话”，地址栏变成 `?threadId=new`；发一句话，结束后地址栏的 `new` 自动换成真实的线程 ID；
6. 点“历史”，可以切回之前的对话。

**涉及的代码**（都在 `web/src/` 下，目录结构照搬源码）：

| 文件 | 作用 |
|---|---|
| `routes/config.tsx`、`App.tsx` | 路由表：首页 `/`、项目列表 `/projects`、聊天页 `/code/:id` |
| `services/api/baseClient.ts` | 发请求，解包后端的 `{code, status, data}`，出错时抛 `APIError` |
| `services/api/projectAPI.ts`、`sessionAPI.ts`、`agentAPI.ts` | 每个后端接口对应一个函数 |
| `services/api/types.ts` | 接口返回的数据类型 |
| `stores/sessionStore.ts` | 全局状态：当前打开的项目、线程、消息 |
| `hooks/useAgent.ts` | 聊天核心：发送、流式接收、停止、错误、轮询 |
| `utils/tools.ts` | 把后端的多轮对话展开成消息列表；判断工具 part |
| `utils/chatMessageReconciliation.ts` | 一轮结束后，用落库的消息替换流式拼出的消息 |
| `pages/Homepage/` | 首页：输入框 + 最近项目 |
| `pages/Projects/` | 项目列表：无限滚动、置顶、重命名、删除 |
| `pages/Chat/` | 聊天页：顶栏、消息列表、输入框 |
| `components/ai-elements/` | 消息列表容器（自动贴底）、消息气泡、Markdown 渲染、加载动画 |
| `components/ui/` | shadcn/ui 组件：按钮、对话框、下拉菜单、弹出层 |
| `server/src/agent/chat.ts` 等 | 后端配合做的三处调整（第 6 节） |
| `server/drizzle/0002_project_prompt.sql` | `projects` 表加 `prompt` 列 |

---

## 1. 单页应用和路由

第 3 步的前端只有一个页面。现在有三个：首页、项目列表、聊天页。

传统网站每换一个页面，浏览器都会向服务器要一份新的 HTML。**单页应用（SPA）** 只加载一次 HTML 和 JS，之后“换页面”其实是 JS 根据地址栏换一批组件显示，不刷新整页。好比一本活页夹：不是换一本书，而是把夹子里的纸换掉。

负责“看地址栏决定显示哪个组件”的库叫**路由**。我们和源码一样用 `react-router` 7：

```tsx
// routes/config.tsx
export const routes: RouteObject[] = [
  { index: true, element: <HomePage /> },          // /
  { path: 'projects', element: <ProjectsPage /> }, // /projects
  { path: 'code/:id', element: <ChatPage /> },     // /code/任意ID
  { path: '*', element: <Navigate to="/" replace /> },
]
```

- `:id` 是**路径参数**，聊天页里用 `useParams()` 取出来，就是项目 ID。
- `?threadId=xxx` 是**查询参数**，用 `useSearchParams()` 读写。

### 把“当前线程”放进地址栏

聊天页打开的是哪个线程，记在地址栏的 `?threadId=` 里，而不是只放在内存中。好处是：

- 刷新页面后还在同一个线程；
- 把链接发给别人（以后有登录和协作时），对方打开的就是同一个对话；
- 浏览器的后退按钮能回到上一个线程。

切换线程时只改地址栏，`useAgent` 发现 `threadId` 变了，再去加载数据：

```tsx
// Header.tsx：点“新对话”
setSearchParams((prev) => { prev.set('threadId', 'new'); return prev })
```

`new` 是约定好的**草稿线程**：“我要开一个新对话，但它在数据库里还不存在”。第 5 节会讲它是怎么变成真实 ID 的。

### Vite 代理与刷新

刷新 `/code/xxx` 时，浏览器会向 Vite 要 `/code/xxx` 这个地址。Vite 开发服务器对不认识的路径一律返回 `index.html`，React 加载后再由路由根据地址显示聊天页。以后部署时（第 7 步）反向代理也要这样配置。

## 2. 请求层：统一解包

后端所有普通接口都返回同一种结构（6a 第 1 节）：

```json
{ "code": 0, "status": "success", "data": { ... } }
{ "code": 1, "status": "error", "message": "Project not found" }
```

如果每个页面都自己判断 `code`，会写很多重复代码。`baseClient.ts` 的 `request()` 统一处理：`code === 0` 时直接返回 `data`，否则抛出 `APIError`，`message` 取后端给的错误信息。页面里只需要：

```ts
try {
  const { project } = await projectAPI.createProject({ prompt })
} catch (err) {
  toast.error(`创建项目失败：${err.message}`)
}
```

`APIError` 还带着 `code`（后端 code，或 `TIMEOUT`、`NETWORK_ERROR`、`HTTP_ERROR`）和 `status`（HTTP 状态码），需要区分错误类型时可以用。这和源码 `baseClient` 的规则一致。

> **源码还做了什么**：把 snake_case 字段转成 camelCase、自动带上登录用户名请求头、给沙箱模式加 URL 参数。我们的后端本来就返回 camelCase，也还没有登录，所以都不需要。

## 3. 状态管理：zustand

聊天页的顶栏要显示项目名和线程列表，消息区要显示消息，它们用的是同一份数据。如果数据只放在某个组件的 `useState` 里，另一个组件拿不到，只能一层层通过参数传下去。

**全局状态库**像办公室里的一块公告板：谁需要数据就去看，谁更新了，所有看着它的人都会收到通知。我们和源码一样用 `zustand`：

```ts
// stores/sessionStore.ts
export const useSessionStore = create<SessionState>((set, get) => ({
  currentSession: null,
  async setSession(sessionId, threadId) {
    const session = await sessionAPI.getSession(sessionId, threadId)
    set({ currentSession: session })   // 所有用到 currentSession 的组件都会重新渲染
  },
  ...
}))

// 组件里：只订阅自己关心的字段
const session = useSessionStore((s) => s.currentSession)
```

store 里只放“多个组件共享”的东西：当前项目（`currentSession`）、请求的线程、是否有一轮在跑（`isChatRunning`，顶栏据此在运行中禁用切换线程）。只有一个组件用的状态（比如输入框里的文字）仍然用 `useState`。

### 晚到的旧请求

快速切换线程 A → B 时，可能 B 的数据先回来，A 的后回来，结果把 B 覆盖掉，界面显示的是 A。这叫**竞态**（6a 第 4 节讲过后端的竞态）。

解决办法是给每次请求编号，回来时检查自己是不是最新的那次，不是就丢掉：

```ts
let loadSeq = 0
const seq = ++loadSeq
const session = await sessionAPI.getSession(...)
if (seq !== loadSeq) return null   // 已经有更新的请求了，丢弃
```

## 4. useChat：AI SDK 的前端部分

6a 里后端把 AI 的输出翻译成了 **AI SDK 的 UI 消息流**。前端用同一个库的 `useChat` 接收，它负责：

- 把用户消息加进列表，发请求；
- 一边读 SSE，一边把 `text-delta` 之类的块拼成消息，界面实时刷新；
- 维护状态 `status`：`ready`（空闲）→ `submitted`（已发出，还没收到内容）→ `streaming`（正在接收）→ `ready`，出错时是 `error`。

可以把 `useChat` 想成一台**录音机**：你只管按“录音”（`sendMessage`）和“停止”（`stop`），磁带怎么转、声音怎么写到带子上，它自己处理。我们只需要告诉它往哪里发、发什么。

```ts
// hooks/useAgent.ts（节选）
const { messages, sendMessage, setMessages, status, stop } = useChat<ChatMessage>({
  id: chatId,                          // `项目ID;线程ID`
  messages: initialMessages,           // 历史消息
  transport: new DefaultChatTransport({
    api: '/api/agent/sandbox/chat',
    prepareSendMessagesRequest: ({ messages, id }) => {
      const [sessionId, threadId] = id.split(';')
      const prompt = 最后一条消息里所有文字拼起来
      return { body: { sessionId, prompt, ...(threadId ? { threadId } : {}) } }
    },
  }),
  onFinish: ..., onError: ...,
})
```

### 为什么只发最后一句

`useChat` 默认把**全部消息**发给后端，因为很多 AI 应用是“无状态”的：每次都把完整聊天记录交给模型。

我们的后端是**有状态**的：历史保存在数据库和 Claude 的会话记录里（6a 第 5 节），后端自己决定怎么续接。前端再把全部消息发过去，既浪费流量，也可能和后端记录不一致。所以和源码一样，通过 `prepareSendMessagesRequest` 改写请求体，只发 `prompt`。

### chatId：一个线程一台“录音机”

`id` 是 `项目ID;线程ID`。**`id` 变了，AI SDK 会新建一个聊天实例**，并用传入的 `messages` 初始化。所以：

- 切换线程 → 加载新线程的数据 → `chatId` 变化 → 新实例自动显示新线程的历史；
- 同一个线程里重新拉取了数据 → `chatId` 没变 → 需要手动 `setMessages(...)`。

`prepareSendMessagesRequest` 里的 `sessionId`、`threadId` 也是从 `id` 拆出来的。这样，发出去的请求一定对应**当前这个实例**所属的线程，不会因为闭包里的旧变量发错线程。

### 历史消息不需要转换

后端存的 `parts` 就是 UIMessage 的 parts（6a 第 4 节），所以 `flattenConversationMessages` 只是把多轮对话按顺序摊平，补上 `id` 和 `conversationId`，不需要改结构。这是 6a 里坚持“存 AI SDK 格式”带来的好处。

## 5. 一轮对话的生命周期

```
用户按 Enter
  │ 防抖：3 秒内只认第一次
  ▼
useChat 加入用户消息，status = submitted ──► 界面显示“思考中…”
  │ POST /api/agent/sandbox/chat  { sessionId, threadId?, prompt }
  ▼
收到 start 块（带 conversationId）、text-delta… status = streaming ──► 文字逐字出现
  │
  ▼
收到 finish 块（带 threadId）
  │ onFinish（只在 finishReason = stop 时）
  ▼
重新拉取 GET /api/sessions/:id?threadId=真实ID
  │ 用落库的消息替换流式拼出的消息（reconcilePersistedMessages）
  │ 如果地址栏是 ?threadId=new，换成真实 ID
  ▼
status = ready
```

### 为什么结束后要“用落库版本替换”

流式过程中，界面上的消息是前端自己一块块拼出来的；数据库里那份是后端按合并规则（6a 第 4 节）写的。两份内容应该一样，但以数据库为准更稳妥：刷新后看到的和现在看到的完全一致，也能拿到后端补充的 metadata。

替换时，如果两边的消息角色顺序一致，就保留本地的消息 id，避免 React 把整条消息卸载再重新挂载。

### 草稿线程：new 怎么变成真实 ID

1. 点“新对话”，地址栏是 `?threadId=new`，`chatId` 是 `项目ID;new`；
2. 发送时请求体带 `threadId: "new"`，后端新建线程（标题取首句前 80 个字）；
3. 后端在 **finish 块**的 metadata 里返回真实的 `threadId`（第 6 节）；
4. `onFinish` 先用这个 ID 拉取数据、回填消息，**之后**再把地址栏的 `new` 换掉。

顺序很重要：源码注释特别说明过，如果先改地址栏，`chatId` 会立刻变化，新实例用的是空消息，界面会闪一下空白。

### 防抖

用户可能手快连按两次 Enter。`sendMessage` 用 lodash 的 `debounce(fn, 3000, { leading: true, trailing: false })` 包了一层：第一次立刻发，之后 3 秒内的调用都忽略。这和源码一致。

另外，运行中发送按钮会变成停止按钮，不能再发。源码在运行中可以“排队发送”，我们没有做排队功能。

### 停止

```ts
await sessionAPI.cancelConversation(conversationId)  // 先让后端停掉沙箱里的 AI
await stopLocalStream()                              // 再断开本地的流
```

`conversationId` 来自哪里：正在运行时，最后一条助手消息的 metadata 里有（来自 start 块）；如果是刷新后在轮询，就用 `streamStatus.conversationId`。

只断开本地流其实也行，因为后端发现连接断了会自动取消（6a 第 4 节）。先调接口是源码的做法，意图更明确，也不依赖连接断开的检测时机。

**草稿线程被中途停止**：本地流断开后收不到 finish 块，拿不到真实的 threadId，地址栏会一直是 `new`，下次发送又会新建一个线程。源码在这里有这个问题。我们的处理是：停止后不带 threadId 拉取一次，后端返回的“最近线程”就是刚建的那个，用它替换地址栏的 `new`。

### 423：项目忙

同一个项目同一时间只能跑一轮（6a 第 4 节）。发送时如果后端返回 423，AI SDK 会把响应原文当作错误。我们用自定义的 `fetch` 记下“这次是 423”，在 `onError` 里显示“项目里有一轮对话正在运行……”，而不是一串 JSON。

### 刷新时上一轮还在跑

后端还在运行，但浏览器刷新后，原来那条 SSE 连接已经断了，新页面无法“接上”。源码用 Redis 实现了**断线续传**（第 8 步再做）。现在的做法是：

1. `GET /api/sessions/:id` 返回 `streamStatus.hasActiveStream: true`；
2. 先显示已经落库的部分内容（后端每 200ms 增量写一次，6a 第 4 节），输入框显示停止按钮；
3. 每 2 秒拉取一次，更新消息，直到 `hasActiveStream` 变成 false。

效果是内容一段一段地更新，而不是逐字出现，但不会丢内容，也能停止。

> **后续变化**：当时"刷新会把这一轮标成 cancelled"，轮询常常还没开始补活就已经被砍掉。第 8 步把流的消费与 HTTP 连接解耦（刷新只是少了订阅者，后台继续跑完），轮询改用 `reconcilePersistedMessages` 增量补回以避免闪烁，并在运行 → 结束时最终回填一次。详见 [第 8 步](08-resume-cancel-version.md)。

### 首页那句话怎么自动发出

```
首页 POST /api/projects { prompt }   后端把 prompt 存进 projects 表
  → 跳到 /code/:id
  → GET /api/sessions/:id 返回 prompt 和 initialPromptState.autoSend
  → 聊天页看到 autoSend = true 且还没有对话，自动发出
```

为什么不在跳转时直接把 prompt 带过去？如果用户在跳转后、发出前刷新了页面，带过去的数据就丢了。存在后端就不怕刷新。这也是源码的做法。

**防止重复发送**有两层：

- 后端：只有“项目里还没有任何线程”时 `autoSend` 才是 true。第一轮开始时就建了线程，之后永远是 false。
- 前端：用 `useRef` 记下“这个项目已经自动发过”。开发模式下 React 的 StrictMode 会把 effect 执行两次（第 3 步讲过），没有这个标记就会连发两条。

## 6. 为配合前端，后端做的三处调整

| 调整 | 源码怎么做 | 为什么需要 |
|---|---|---|
| 聊天接口 `threadId` 可选：不传用最近的线程（没有就新建），传 `new` 新建 | `ChatThreadResolverService.resolveForWrite` | 草稿线程、首页自动发送（新项目还没有线程） |
| finish 块带 `messageMetadata: { conversationId, threadId }` | `run-finalization.service.ts` | 前端靠它把 `new` 换成真实 ID |
| `projects.prompt` 列，`GET /api/sessions/:id` 返回 `prompt` 和 `initialPromptState` | `sessions.prompt`、`utils/initial-prompt-state.ts` | 首页那句话的自动发送 |

几个细节：

- 新建线程放在**并发检查之后**：项目忙（423）时不会白白建出一个空线程。
- `initialPromptState` 的判断规则照搬源码，去掉了旧版会话迁移相关的分支，放在 `server/src/routes/initial-prompt-state.ts`。
- AI SDK 收到 finish 块里的 `messageMetadata` 时，会合并进消息的 metadata。所以前端在 `onFinish` 里直接读 `message.metadata.threadId`。

### 顺手修的一个排序问题

写测试时发现：选“最近的线程”用的是 `ORDER BY last_message_at DESC`，但 **PostgreSQL 降序时把 NULL 排在最前面**。从没发过消息的空线程 `last_message_at` 是 NULL，反而排到了刚聊过的线程前面。

源码写的是 `DESC NULLS LAST`。我们改成一致，并且让 6a 的 `GET /api/sessions` 和这次的线程选择共用同一个排序：

```ts
export const latestThreadsFirst = [sql`${threads.lastMessageAt} desc nulls last`, desc(threads.updatedAt)]
```

## 7. 页面上的几个细节

### Markdown：streamdown

AI 的回复是 Markdown，要渲染成标题、列表、代码块。普通的 Markdown 库遇到“写到一半”的内容（比如代码块只有开头的 ```）会渲染错乱。`streamdown` 是专门为流式输出设计的，能正确处理未闭合的语法。源码也用它。

`MessageResponse` 用 `memo` 包了一层，只有文字变化时才重新渲染。消息很多时，正在输出的那条变化，其他消息不用跟着重新渲染。

Tailwind 只会为它扫描到的类名生成样式。streamdown 的类名写在它自己的包里，所以 `index.css` 要加一行 `@source`，让 Tailwind 也扫描它。

### 自动贴底：use-stick-to-bottom

AI 输出时，消息越来越长，页面应该自动滚到底部。但如果用户往上翻着看之前的内容，再强行拉到底就很烦人。`use-stick-to-bottom` 处理了这两种情况：在底部时跟随，用户离开底部后停止跟随，并显示一个“回到底部”按钮。

### 输入法：别把拼音发出去

用中文输入法打字时，在拼音还没选字的阶段按 Enter，是“确认输入的英文字母”，不是“发送”。浏览器在这个阶段会标记 `isComposing`：

```ts
if (isComposingRef.current || e.nativeEvent.isComposing) return
```

两个都判断，是因为个别浏览器在选字结束那一下的事件顺序不一样。这是源码里的写法。

### 加载提示

`status` 是 `submitted` 或 `streaming` 时，列表末尾显示一行流光文字：最后一条还是用户消息时显示“思考中…”，助手已经开始输出后显示“生成中…”。源码用 motion 动画库实现流光，我们用一段 CSS 动画实现同样的效果，少一个依赖。

### 思考和工具调用（6c 再做）

助手消息按 `parts` 顺序渲染：`text` 用 Markdown 显示；`reasoning`（思考）和 `tool-*`（工具调用）这一步先各显示一行占位（“已思考”“调用工具 Bash ✓”）；`step-start` 和其他类型不显示。6c 会换成源码那样可以展开的卡片。

> **后续变化**：第 6c 步已完成上面的替换——思考变成带计时的折叠块，工具调用按用途分成 Bash、文件变更、浏览合并、Todo 和通用卡片，并在助手消息末尾显示整轮耗时。详见 [第 6c 步](06c-message-cards.md)。

## 8. shadcn/ui：复制进项目的组件

对话框、下拉菜单这类组件，要处理很多细节：按 Esc 关闭、焦点不能跑到对话框外面、屏幕阅读器能读出来、点外面关闭……这些叫**可访问性**和**交互行为**，自己写很容易漏。

- **Radix UI** 只负责行为，不带任何样式；
- **shadcn/ui** 是一套“用 Radix + Tailwind 写好的组件源码”。它不是装进 `node_modules` 的库，而是**把源码复制到你的项目里**（`components/ui/`），想怎么改就怎么改。

源码前端就是这样做的。我们只复制了这一步用到的 4 个：`button`、`dialog`、`dropdown-menu`、`popover`。

`cn()`（`lib/utils.ts`）是 shadcn 的标配工具函数：拼接类名，并且在 Tailwind 类名冲突时保留后面的。比如 `cn('p-2', 'p-4')` 得到 `'p-4'`。组件可以有默认样式，使用时又能覆盖。

## 9. 测试

| 测试文件 | 测什么 |
|---|---|
| `services/api/baseClient.test.ts` | 成功解包、失败抛 APIError、非 JSON 错误、请求体和查询参数 |
| `utils/tools.test.ts` | 历史消息展开、工具 part 判断 |
| `pages/Chat/components/chat-input/ChatInput.test.tsx` | Enter 发送、Shift+Enter 和输入法组字时不发送、失败时保留文字、运行中显示停止 |
| `App.test.tsx` | 首页建项目并跳转；草稿线程完整一轮（流式 → 地址栏换 ID）；自动发送；423 提示；刷新后轮询 |

`App.test.tsx` 用 `vi.stubGlobal('fetch', ...)` 替换掉浏览器的 `fetch`，按 URL 返回假数据。聊天接口返回一段拼好的 SSE 文本，`useChat` 会像对待真实后端一样解析它。这样不用启动后端，也能测试“发送 → 流式 → 结束 → 拉取 → 换地址栏”的整个流程。

两个踩坑：

- jsdom（测试用的“假浏览器”）没有 `ResizeObserver`，`use-stick-to-bottom` 需要它。在 `test-setup.ts` 里补了一个什么都不做的实现。
- 一轮结束后 `chatId` 变化，消息会以落库版本重新渲染，**DOM 节点会被替换**。测试里先拿到的节点随后会脱离页面，所以断言要等地址栏更新后再重新查找。

## 10. 和源码的差异

| 方面 | 源码 | 我们 | 原因 |
|---|---|---|---|
| 页面布局 | 聊天区 + 右侧工作区（预览、文件、Git、部署……） | 只有聊天区 | 工作区属于后续步骤 |
| 输入框 | 附件、@引用、技能、MCP、模型选择、Prompt 增强、排队发送 | 文字 + 发送/停止 | 后续按需加 |
| 断线续传 | Redis + resumable-stream | 每 2 秒轮询 | 第 8 步沿用轮询兜底，见 [08 文档](08-resume-cancel-version.md) |
| 草稿线程中途停止 | 地址栏留在 `new`，下次发送会再建一个线程 | 停止后换成刚建的线程 | 修复源码的问题 |
| 登录、埋点、协作、计费 | 有 | 无 | 内部系统耦合，个人项目不需要（登录在第 9 步） |
| 流光动画 | motion 库 | CSS 动画 | 少一个依赖 |
| 首页 | 项目分组、Git 导入、模板 | 输入框 + 最近 6 个项目 | 精简 |

## 11. 常用命令

```bash
cd web
pnpm dev          # 开发服务器，http://<IP>:5173
pnpm test         # 组件测试
pnpm typecheck    # 类型检查
pnpm build        # 打包（产物在 dist/）
```

## 12. 动手练习

1. 打开浏览器开发者工具的 Network 面板，发一条消息，点开 `chat` 请求的 EventStream（或 Response），对照第 5 节的生命周期图，看每一块是什么时候到的。
2. 点“新对话”发一句话，观察地址栏的变化；再在下一个新对话里发一句很长的任务，中途点停止，看地址栏有没有变成真实 ID。
3. 发一条耗时较长的消息，运行中刷新页面，观察内容是怎么一段段更新的。
4. 在 `useAgent.ts` 里把 `prepareSendMessagesRequest` 返回的 body 打印出来，切换几个线程分别发送，确认 `threadId` 每次都对。
5. 想一想：如果把 `onFinish` 里“先拉取、再换地址栏”的顺序反过来，界面会发生什么？改一下试试，再改回来。

## 小结

| 概念 | 一句话 |
|---|---|
| 单页应用与路由 | 只加载一次页面，按地址栏切换组件；线程记在 `?threadId=` 里，刷新不丢 |
| 统一解包 | `request()` 统一处理 `{code,data}`，页面只关心成功的数据和 `APIError` |
| zustand | 多个组件共享的状态放进 store；请求编号防止旧数据覆盖新数据 |
| useChat | AI SDK 的前端部分，负责发送、解析流、维护消息和状态 |
| 只发 prompt | 后端有状态，历史由后端维护 |
| chatId | `项目ID;线程ID`，变化时新建实例并用历史初始化 |
| 落库版本替换 | 一轮结束后以数据库为准，保证刷新前后一致 |
| 草稿线程 | `new` 由后端建出真实线程，finish 块带回 ID，先回填再换地址栏 |
| 自动发送 | prompt 存后端，`autoSend` 由后端判断，前端再用 ref 去重 |
| streamdown / 贴底 / 输入法 | 流式 Markdown、跟随但不打扰、组字时按 Enter 不发送 |
| shadcn/ui | Radix 负责行为、Tailwind 负责样式，源码复制进项目 |
