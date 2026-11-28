# 第 6c 步：思考过程、耗时与工具卡片

**这一步的目标**：把 6b 里"一行占位"的思考过程和工具调用，换成真正能看的界面。回复结束后还要显示这一轮花了多久。

> 仍然对齐原项目（源码）前端：组件分工、卡片类型、显示规则、耗时格式都照着源码来；做不到的、或者属于后续步骤的，在[第 8 节](#8-和源码的差异)逐条说明。

**怎么体验**（后端和前端都要在运行，见根 README 的"启动"）：

1. 浏览器打开 `http://<机器 IP>:5173`，进入任意一个项目；
2. 发一句会让 AI 动文件的请求，例如"新建一个 hello.txt，内容是 hello"；
3. 回复过程中能看到"思考中…"的折叠块，点开可以看思考内容；
4. 思考结束后标题变成"已思考 N 秒"，1 秒后自动收起；
5. 工具调用不再是一行字：写文件是带 `+N/-M` 的文件卡片，执行命令是可展开的终端卡片，连续读文件会合并成"已浏览 N 个文件"；
6. 一轮结束后，助手消息末尾出现一个时钟图标和耗时（如 `4s`、`1m5s`）；刷新页面后耗时还在。

**涉及的代码**（都在 `web/src/` 下）：

| 文件 | 作用 |
|---|---|
| `components/ai-elements/reasoning.tsx` | 思考折叠块：计时、自动收起、渲染思考内容 |
| `pages/Chat/components/message/tool-parts/ToolCards.tsx` | Bash、文件变更、浏览合并、Todo、通用工具五种展示 |
| `pages/Chat/components/message/AssistantMessage.tsx` | 把一条消息里的 parts 分发给对应组件；末尾显示整轮耗时 |
| `pages/Chat/components/chat-panel/ChatPanel.tsx` | 从会话里的起止时间算出每轮耗时，传给助手消息 |
| `utils/tools.ts` | 读取工具参数、判断工具类型、分组、生成增删行、格式化耗时 |
| `services/api/types.ts` | `Conversation` 补上 `createdAt` / `finishedAt` |

---

## 1. 一条回复为什么是"一串积木"

6b 里我们说过：后端发的不是一整段文字，而是一串 `UIMessageChunk`（UI 消息块）。AI SDK 在浏览器里把这些块拼成一条消息的 `parts` 数组。一次真实回复可能是这样：

```json
[
  { "type": "reasoning", "text": "先看一下目录结构……" },
  { "type": "tool-Write", "toolCallId": "t1", "state": "output-available",
    "input": { "file_path": "/workspace/hello.txt", "content": "hello v-code" },
    "output": "File created successfully" },
  { "type": "text", "text": "完成。" }
]
```

把它想成一串乐高积木：有"思考"积木、"工具调用"积木、"正文"积木。6b 只认真渲染了正文积木，其余各画一行字。6c 就是给每种积木做一个合适的展示盒。

注意两个真实数据里的细节（这些决定了代码怎么写）：

- 落库的 `reasoning` part **没有 `state` 字段**（`message-writer.ts` 只写 `type` 和 `text`），所以从历史里读出来的思考块不是"流式中"；
- 工具 part 叫 `tool-Write` 这种形式，参数用 Claude SDK 的字段名 `file_path`，输出是**字符串**（源码前端还会遇到 `[{text}]` 数组，我们的读取函数两种都兼容）。

## 2. 分发：谁来决定每块积木长什么样

`AssistantMessage.tsx` 里是一个 `for` 循环，从头到尾遍历 `parts`：

- `text` → `MessageResponse`（Markdown）；
- `reasoning` → `Reasoning` 折叠块；
- 命令类工具（`Bash` / `exec_command`）→ `BashToolCard`；
- `TodoWrite` → `TodoResponse`；
- 其余工具 → `GenericToolCall`（一行摘要 + 状态图标）；
- 文件工具和 Read/Grep/Glob 不在这里逐个渲染，而是**先分组再整组渲染**。

分组是 6c 里唯一有点绕的地方。以文件工具为例：一次 `Write` 在流式过程中可能先来一个"参数到了"的 part，再来一个"结果到了"的 part（落库后 `mergeParts` 会把它们合并成一个，但流式中是两个）。如果逐个渲染，用户会看到两张一样的卡片。所以 `groupFileToolParts` 把**连续且 `toolCallId` 相同**的 part 归成一组，交给一张 `FileChangeCard`。

循环里遇到一组的开头时，渲染整组，然后把下标跳过去：

```ts
i += fileGroup.length - 1
```

`groupConsecutiveExplorationTools` 做的是另一件事：模型经常连着读五六个文件，全列出来会刷屏，所以把连续的 `Read` / `Grep` / `Glob` 合成一行"已浏览 N 个文件、M 次搜索"，点开才看明细。

## 3. 思考块：计时器 + 自动收起

`components/ai-elements/reasoning.tsx` 对应源码的两个文件（`ai-elements/reasoning.tsx` 和 `ThinkingBlock.tsx`），这里合成了一个组件，逻辑相同：

| 状态 | 标题 |
|---|---|
| 正在流式输出（`part.state === 'streaming'`） | `思考中…`（流光文字） |
| 刚刚结束 | `已思考 N 秒` |
| 从历史里读出来（没有计时起点） | `已思考` |

计时是**纯前端**的：第一次进入 `isStreaming` 时记下 `Date.now()`，结束时算差值。这里没有后端参与，也没有存进数据库——像你按了一下秒表，页面一刷新秒表就清零了。所以源码在历史消息里显示的是 "Thought for a few seconds"（含糊说法），v-code 显示"已思考"。

另外两个细节：

- `isStreaming` 从 true 变 false 后，1 秒自动收起折叠块（源码的 `AUTO_CLOSE_DELAY`），避免思考内容长期占屏幕；
- 用户手动展开过之后，不再自动收起（`hasAutoClosed` 只让它发生一次）；
- 极短的思考至少显示 1 秒，不会出现"已思考 0 秒"。

## 4. 回复结束后的耗时：数据其实早就在接口里

这是本步你特别提到的需求。源码里有**两种**时间：

| 位置 | 源码怎么算 | 刷新后 |
|---|---|---|
| 思考块标题 | 前端秒表计时 | 只剩含糊文案 |
| Checkpoint 卡片上的时钟图标 | 后端 `Date.now() - conversationStartTime`，存进**版本记录**的 `duration`，前端用 `formatDuration` 显示 | 能显示（但要版本功能存在） |

第二个才是"回复结束后展示这一轮用了多久"。v-code 还没做版本快照（路线图第 8 步），但可以提前实现，而且**不用改后端**：

- `server/src/agent/chat.ts` 的 `listThreadConversations` 返回的是整行对话记录，`createdAt` / `finishedAt` 本来就在 `GET /api/sessions/:id` 的响应里，只是 6b 的前端类型没声明这两个字段；
- 所以 6c 只补了 `Conversation` 类型和一段计算：`ChatPanel` 把每个对话的 `finishedAt - createdAt` 存进一个 `Map`（按 `conversationId` 索引），助手消息通过 `message.metadata.conversationId` 找到自己属于哪一轮；
- 只有已结束（`finishedAt` 有值）且耗时大于 0 才显示，运行中、加载中不显示；
- 格式照搬源码 `utils/common/string.ts` 的 `formatDuration`：不足 1 秒显示 `1s`，秒数四舍五入，超过 60 秒显示 `1m5s`。

**和源码的差异**：源码把耗时挂在 CheckpointCard（版本卡片）上，v-code 暂时挂在助手消息末尾。等第 8 步做版本快照时再挪进卡片。

> **后续变化**：第 8 步已把耗时挪进 `CheckpointCard`，数据来自 `versions.duration_ms`；只有没有 ready 存档的轮次（取消、失败、旧数据）才用这里的 `createdAt/finishedAt` 兜底。详见 [第 8 步](08-resume-cancel-version.md)。

用真实模型验证过的一轮：接口返回 `createdAt=06:45:17.518`、`finishedAt=06:45:21.035`，差 3517ms，页面显示 `4s`。

## 5. 工具卡片分别长什么样

全部放在 `tool-parts/ToolCards.tsx`，共用一个 `ToolCard` 外壳：头部一行摘要 + 右侧状态，点击展开内容（用 `radix-ui` 的 `Collapsible`，和源码的 shadcn Collapsible 是同一个东西）。

| 工具 | 展示 |
|---|---|
| `Bash` / `exec_command` | 描述 + 命令，运行中显示转圈，展开看 `$ 命令` 和输出 |
| `Write` / `Edit` / `Replace` / `Delete` | 文件名、`+N/-M` 增删行数，展开看逐行 diff（绿增红删）；失败显示 `failed`，删除显示 `deleted` |
| 连续的 `Read` / `Grep` / `Glob` | 单个时一行"读取 a.ts"；多个时"已浏览 2 个文件、1 次搜索"，可展开 |
| `TodoWrite` | 任务清单：完成打勾、进行中转圈、待办空心圆 |
| 其他工具 | 一行"调用工具 X" + 完成 / 失败 / 运行中图标 |

**增删行怎么来的**：`buildToolDiff` 直接读工具参数——`Write` 的 `content` 全是新增行，`Edit` / `Replace` 的 `old_string` 是删除行、`new_string` 是新增行，末尾空行不算。`Write` 的参数是模型写文件**之前**发出的，所以卡片在工具刚调用时就能显示内容，不必等结果回来。

## 6. 读取工具参数的几个坑

`utils/tools.ts` 新增了一批小函数，都在做"把不同来源的数据抹平"：

- `getToolInput`：Claude SDK 用 `file_path`，源码前端用 `filePath`，这里补一个别名，后面所有函数统一读 `filePath`；
- `getToolFilePath` / `getToolCommand`：依次尝试 `filePath`、`file_path`、`path` / `command`、`cmd`；
- `getToolOutputText`：v-code 后端写的是字符串，源码是 `[{text}]` 数组，两种都能读；其他对象转成 JSON 文本；
- `getToolState`：状态是 `input-streaming`（参数还在传）、`input-available`（参数到齐，等待执行）、`output-available`（完成）、`output-error`（失败）；
- `isFileToolName` / `isCommandToolName` / `isExplorationTool`：按工具名归类，决定用哪张卡片。

`UIMessage` 的 `parts` 是 TypeScript 的联合类型（`text` 有 `text`，工具 part 有 `input`，彼此不认识）。所以读取时用 `fields(part)` 先当成普通对象，再安全地判断类型——这是源码里大量 `as any` 想解决的同一个问题，v-code 收敛到一个函数里。

## 7. 测试与验证

新增 9 个测试，前端共 **24 个测试全部通过**：

| 文件 | 覆盖 |
|---|---|
| `utils/tools.test.ts` | 参数读取、输出兼容、两种分组、增删行、`formatDuration` |
| `components/ai-elements/reasoning.test.tsx` | 流式 → 结束的标题变化、历史消息自动收起 |
| `pages/Chat/components/message/AssistantMessage.test.tsx` | 每种 part 的卡片、展开命令/文件 diff、耗时显示与隐藏 |
| `App.test.tsx` | 一轮结束后重新拉取会话并显示 `12s`（集成链路） |

其他验证：

```bash
cd web
pnpm test          # 24 passed
pnpm typecheck     # 通过
pnpm build         # 通过
```

真实验证：通过 5173 代理用真实模型发了一句"新建 hello.txt"，SSE 里出现 `reasoning-start/delta/end`、`tool-input-available`、`tool-output-available`、`finish`；随后 `GET /api/sessions/:id` 返回的落库 part 是 `reasoning` + `tool-Write`（`file_path`、`state: output-available`、`output` 字符串）+ `text`，起止时间相差 3517ms。这正是组件测试里用的数据形状。

**页面最终视觉效果仍需你在浏览器里确认**（本机没有浏览器自动化工具）。

## 8. 和源码的差异

| 源码做法 | v-code | 原因 |
|---|---|---|
| 思考时长用前端秒表，历史显示 "Thought for N seconds" / "a few seconds" | 同样的秒表，中文标题；历史显示"已思考" | 界面语言统一；后端没存思考时长，这是双方共同的限制 |
| 整轮耗时挂在 `CheckpointCard`，来自版本记录的 `duration` | 6c 挂在助手消息末尾，来自 `conversations.createdAt/finishedAt`；第 8 步已挪回卡片 | 6c 时版本快照还没做；后端时间戳本来就在接口里，现在作为无存档轮次的兜底 |
| `FileChangeCard` 用 `@pierre/diffs` 计算 hunk，支持 `apply_patch_call` | 直接按 `Write.content` / `Edit.old_string→new_string` 生成增删行 | 不引新依赖；v-code 的 runner 用的是 Claude SDK 工具，不会发 `apply_patch_call` |
| 文件卡片点击路径可打开编辑器（`useEditorFileStore`） | 只显示相对路径 | v-code 还没有文件编辑器（后续步骤） |
| 拆成 `BashToolCard.tsx`、`FileChangeCard.tsx`、`ExplorationGroup.tsx`、`TodoResponse.tsx`、`ToolCall.tsx` 五个文件 | 合成一个 `ToolCards.tsx` | 逻辑体量小，放一起更好读 |
| `Reasoning` 用 Context 拆成 `Reasoning` / `Trigger` / `Content` 三个组件 | 一个组件 | 只有一处使用，不需要 Context |
| 浏览合并是英文（"Explored 2 files"） | 中文（"已浏览 2 个文件"） | 界面语言统一 |
| 还有 `data-status` 状态卡、DeepAgents 子代理卡、`sandbox_build_url` 预览卡、Figma/MCP/Skill 专用卡 | 不做 | v-code 后端不发这些事件，或属于预览、Git、部署、MCP 等后续步骤 |
| 复制按钮只在 Checkpoint 出现时显示 | 不做 | 依赖版本功能，且 6b 未实现复制 |

## 9. 常用命令

```bash
cd web
pnpm dev                      # 开发服务器，http://<IP>:5173
pnpm test                     # 前端测试
pnpm typecheck                # 类型检查
pnpm build                    # 构建（含类型检查）

# 看真实一轮对话的落库 parts（把 <SID> 换成项目 ID）
curl -s "http://127.0.0.1:4000/api/sessions/<SID>" | python3 -m json.tool | less
```

## 10. 动手练习

1. 把 `AUTO_CLOSE_DELAY` 改成 5000，观察思考块收起的时机；
2. 在 `formatDuration(0)` 之外，给 `formatDuration` 加一个"超过 1 小时显示 `1h2m`"的规则，并补测试；
3. 给 `GenericToolCall` 加上工具输出的展开区域，让陌生工具也能看到结果；
4. 想一想：如果后端以后把思考时长也存进 `messages.metadata`，历史消息里怎样显示真实的"已思考 N 秒"？哪些文件需要改？

## 小结

这一步没有改后端、没有加数据库迁移，全部在前端完成：把一条消息里的 `parts` 按类型分发，思考用折叠块加秒表，工具按用途做成卡片，整轮耗时从会话接口已有的时间戳算出来。源码里"耗时"依赖版本快照，v-code 用对话记录提前实现了同样的体验，等第 8 步做了版本再挪回卡片里。下一步是第 7 步"平台部署"。
