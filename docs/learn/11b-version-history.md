# 第 11b 步：版本管理（前端）—— 历史面板、左右对照与卡片联动

**这一步的目标**：11a 后端已经能回答「这一轮改了什么」，11b 把这些数据显示到浏览器里，并把聊天区的存档卡片和右侧工作区连起来。这一篇只讲前端，后端一行未改。

> 打个比方：11a 给相册里的每张照片贴好了「改动清单」。11b 给相册装了一个玻璃柜（右侧「版本」tab），能翻照片、能点开两份文件并排看红线绿线；聊天里那张小卡片则变成了一个「带我看这张」的按钮——点一下，玻璃柜自动翻到对应那页。

---

## 1. 源码是怎么做的

- **入口**：工作区侧栏有 `preview / files / history / git / environment / deploy` 六个 tab，「版本历史」tab 里是 `VersionHistoryPanel`，点进某个版本是二级详情页 `VersionDetailView`。
- **差异渲染**：`VersionDiffFileBlocks.tsx` 用 `@pierre/diffs` 的 `MultiFileDiff` + WorkerPool 渲染，支持 Unified / Split 切换、过滤、按文件懒加载；`CheckpointCard` 上的 `View Diff` 会开一个 90vw 大弹窗，复用同一套渲染。
- **恢复后的联动**：`versionRestoreRefresh.ts` 编排「同步工作区文件 → 刷新版本列表 → 刷新会话」，最后广播一个 `version-restored` 事件，预览面板监听到就重新加载 iframe。
- **状态**：`useVersionStore` 管列表、当前版本、切换/恢复、乐观插入的 pending 版本。

v-code 有意简化：不引入 `@pierre/diffs`（10a 已经装了 Monaco，它自带 `DiffEditor`）、不做版本链指针与乐观版本（v-code 没有 pending 状态）、不做全屏详情页（右侧工作区宽度有限，做成列表 ↔ 详情两级切换更省地方）。

---

## 2. 逐个文件看这次改了什么

### 2.1 `web/src/services/api/types.ts` 与 `versionAPI.ts`

新增 `VersionInfo`（列表一行）、`VersionDiffFile`（一个文件的变更）、`VersionDiffResult`（含 `stats` 与 `files`）三个类型。`versionAPI` 只封装两个只读接口：

| 函数 | 接口 |
|---|---|
| `listVersions(sessionId)` | `GET /api/sessions/:id/versions` |
| `getDiff(sessionId, { to, from?, filePath? })` | `GET /api/sessions/:id/versions/diff` |

恢复沿用第 8 步的 `sessionAPI.restoreVersion`，不重复封装。

### 2.2 `web/src/utils/versionEvents.ts`（新文件）

聊天区的 `CheckpointCard` 和右侧的 `WorkspacePanel` 隔着好几层组件，如果靠 props 一层层传，改动会很大。这里用浏览器原生的 `CustomEvent` 做轻量联动，和源码广播 `version-restored` 是同一个思路：

- `requestVersionDiff(versionId)`：卡片点「查看改动」时发 `vcode:view-version-diff`，`detail` 里带版本 id。
- `notifyVersionRestored()`：恢复成功后发 `vcode:version-restored`。

`WorkspacePanel` 监听第一个事件就切到「版本」tab 并展开那一版；监听第二个事件就重新列文件、拉起预览、给 iframe 换一个刷新参数。`VersionHistoryPanel` 也监听第二个事件刷新列表。

**为什么不用全局状态库**：这些是一次性的「通知」，不是需要长期保存的数据；事件发完就结束，不需要引入新的 store，也不必担心切换项目后残留状态。

### 2.3 `web/src/pages/Chat/components/workspace/VersionDiffView.tsx`（新文件）

版本详情：左侧 160px 的变更文件清单，右侧是 Monaco 的 `DiffEditor`。

- 组件挂载时先调 `getDiff({ to })`，拿到 `mode: 'index'` 的轻量清单（只有路径、类型、增删行数，没有正文）。
- 点某个文件才调 `getDiff({ to, filePath })`，拿到 `mode: 'file'` 的新旧正文，交给 `DiffEditor` 的 `original` / `modified`。这就是源码「按需懒加载」的思路，避免一次把整个项目的两份文件都拉回浏览器。
- `isBinary` 或 `tooLarge` 的文件不再发请求，直接显示占位说明；后端本来也不给正文。
- 语言高亮复用 10a 的 `languageFromPath()`；编辑器设为 `readOnly: true`、`renderSideBySide: true`。
- 容器加了 `min-h-0`：flex 布局里子项默认 `min-height: auto`，不写会让 Monaco 算错高度（10a 踩过同一类坑）。

### 2.4 `web/src/pages/Chat/components/workspace/VersionHistoryPanel.tsx`（新文件）

列表页：按后端给的时间倒序展示，每行有「vN + 这一轮用户第一句话」、时间、文件数、耗时，以及两个按钮。

- 「查看改动」切到详情；`focusVersion` 变化（卡片联动）时直接展开对应版本。
- 「恢复」用 `Popover` 二次确认，成功后弹提示、关掉确认框、广播刷新事件、重新拉列表。确认框是**受控**的，否则恢复完它不会自己关上。
- 存档失败的版本显示失败原因，两个按钮都禁用。
- 没有版本时提示「完成一轮对话后会自动存档」。

### 2.5 `web/src/pages/Chat/components/workspace/WorkspacePanel.tsx`

`Tab` 从两个变三个，加「版本」按钮和 `VersionHistoryPanel`。另外多了两个事件监听：卡片联动切 tab、恢复后刷新文件树与预览。

**为什么按钮叫「版本」不叫「历史」**：顶栏已经有一个「历史」按钮（切换历史对话线程），两个同名按钮既让用户分不清，也会让按名字查找的自动化测试匹配到两个。内部 tab 标识仍叫 `history`，只是显示文案区分开。

### 2.6 `web/src/pages/Chat/components/checkpoint/CheckpointCard.tsx`

存档卡片多了一个「查看改动」图标按钮，点了发 `requestVersionDiff(versionId)`；恢复成功后多一句 `notifyVersionRestored()`，让文件树和预览跟着刷新（以前只弹一个提示）。

---

## 3. 一次完整的用户操作

1. AI 跑完一轮，后端写版本、算改动清单；前端在助手消息末尾显示存档卡片。
2. 点卡片上的「查看改动」→ 事件 → 工作区自动切到「版本」tab → 直接展开这一版的详情 → 拉轻量清单。
3. 点清单里的文件 → 拉该文件新旧正文 → Monaco 左右对照显示增删行。
4. 点「返回版本列表」可以看到所有版本；点另一版的「恢复」并二次确认 → 后端把快照覆盖写回沙箱 → 广播事件 → 文件树、预览 iframe、历史列表一起刷新。

---

## 4. 怎么验证

- `VersionDiffView.test.tsx`（5 个）：先拉清单、点文件才拉正文并断言传给编辑器的新旧内容；二进制文件不请求正文；无变更、接口报错、返回列表。
- `VersionHistoryPanel.test.tsx`（5 个）：倒序列表与标题/耗时、空列表、失败版本禁用按钮、恢复必须二次确认且成功后广播事件、卡片联动直接展开。
- `WorkspacePanel.test.tsx`（新增 2 个）：手动切「版本」tab 并进详情再返回；卡片事件自动切 tab 并展开。
- `CheckpointCard.test.tsx`（新增 2 个）：查看改动广播的版本号正确、恢复成功后广播刷新事件。
- 全量：web **59 个测试通过**（原 45 + 新增 14）、`tsc --noEmit` 通过、`vite build` 通过（4247 个模块，约 45 秒）；`git diff --check` 干净。
- 本地 dev：5173 代理下两个新接口返回 401（说明请求到了后端鉴权，路由与代理都生效），登录后可看到真实数据。

**仍需要你在浏览器里确认**：本地 5173 刷新后，让 AI 生成两轮代码 → 点卡片「查看改动」是否自动跳到「版本」tab、左右对照是否正常、恢复后文件树与预览是否同步刷新。本机没有浏览器自动化工具，这一步由人工确认。

---

## 5. 与源码的差异（有意简化）

| 项 | 参考项目 | v-code 11b | 理由 |
|---|---|---|---|
| diff 渲染 | `@pierre/diffs` + WorkerPool + 多文件虚拟列表 | 已装的 Monaco `DiffEditor`，一次看一个文件 | 零新增依赖，面板较窄 |
| 页面结构 | 独立全屏 `HistoryPage` + 侧栏六个 tab | 工作区第三个 tab，列表 ↔ 详情切换 | 右侧宽度有限 |
| 状态管理 | `useVersionStore`（列表、当前/已发布版本、乐观版本、切换/改名/删除） | 组件内 state + 两个事件 | 无版本指针、无 pending 状态、无管理功能 |
| 联动方式 | `version-restored` 广播 + 编排刷新 | 两个 `CustomEvent` | 一样思路，去掉编排层 |
| 卡片 | View Diff 90vw 弹窗 | 跳到右侧详情 | 复用同一块面板 |

**已知限制**：一次只对照一个文件（没有多文件同屏）、不支持任意两版对比的下拉选择（界面默认与父版本比，后端其实已支持 `from`）、不显示行级 `hunks` 以外的统计（正文交给 Monaco 自己算高亮）、diff 编辑器在很窄的面板里会自动挤成行内模式。

---

## 6. 下一步

第 11 步（版本管理 M3）到此完成。之后是静态网站发布（M4）、MCP/Skill、OpenSandbox、容器部署。
