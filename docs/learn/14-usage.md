# 第 14 步：把「用了多少」摆到眼前（用量统计）

第 1～13 步已经把每轮对话的账悄悄记下来了：读了多少 token、写了多少、缓存命中多少、什么时候开始/结束。这一步只是把账本翻出来给用户看，**不新建表、不接外部监控、不算钱**。

## 数据本来就在库里

第 6a 步的 `chat.ts` 在一轮结束时调用 `finalize()`，把 `input_tokens` / `output_tokens` / `cache_read_tokens` 和 `finished_at` 写进 `conversations`；轮次状态（`completed` / `failed` / `cancelled`）也在同一行。所以这一步的后端只做两件事：查出来、加起来。

一个容易绕晕的地方：`conversations` 只记 `thread_id`，项目名在 `projects` 上，中间要经 `threads`。所以查询是

```
conversations ──thread_id──> threads ──project_id──> projects ──owner_id──> 当前用户
```

`owner_id = req.userId` 这一条最重要：只统计自己的项目，别把别人的账算进来。

## 统计口径（写进纯函数，方便单测）

`server/src/usage/service.ts` 的 `summarizeUsage(rows)` 是纯函数，喂一组行就出结果：

- **轮次**：只算有 `finished_at` 的轮次；还在跑的不算。
- **三类 token**：输入 / 输出 / 缓存读分开累加，字段为 `NULL` 当 0（早期轮次可能没记）。
- **耗时**：`finished_at - created_at`，**只累加 `completed` 的轮次**。失败/取消的轮次也会记轮次和 token（模型可能已经花了），但不把等待时间算进「总耗时」，免得数字虚高；负数一律归 0。
- **按项目分组**：用 `Map` 按 `projectId` 聚合，按轮次倒序。
- **最近明细**：查询已经按 `created_at` 倒序，取前 20 条，带上项目名、模型、状态、三类 token 与本轮耗时。

接口是 `GET /api/usage/summary?days=`：不传 `days` 就是全部历史，传了就只看最近 N 天（1～365，zod 校验，非法参数 400）。空库返回全 0 和空列表，不是 404。

## 为什么不算钱

模型的单价表会变，而且网关实际计费口径我们并不知道（缓存读、缓存写、不同模型价格都不一样）。凭印象乘一个价目表只会给错数字，所以首版只报「用了多少」，不报「花了多少钱」。源码里有 `cost_usd` 字段，但那是平台内部结算口径，个人项目照搬没有意义。

## 前端：一张卡片 + 一个弹窗

`web/src/pages/Projects/components/UsageSummary.tsx` 挂在项目列表页标题下面：

- 卡片三个数字：对话轮次、Token 总量（三类相加）、总耗时（复用 `utils/tools.ts` 的 `formatDuration`，0 毫秒显示 `0s`）；
- 「查看明细」打开 `Dialog`，两张表：按项目分组、最近轮次；
- 接口失败给一行红色提示 +「重试」；加载中显示「读取用量…」；没数据时明细里给空态。

没有新路由、没有新页面、没有图表库——延续 13b 的「别做复杂」。

## 亲手试一遍

进聊天页发两轮对话 → 回项目列表页 → 卡片上的轮次和 token 应该变多 → 点「查看明细」能看到按项目分组和刚才那两轮。也可以在终端直接看接口：

```bash
curl 'http://localhost:4000/api/usage/summary'          # 全部历史
curl 'http://localhost:4000/api/usage/summary?days=7'   # 最近 7 天
```

## 验证结果

- 后端新增 6 个单测：纯函数（分组、NULL 当 0、失败不计耗时、空数据、最近 20 条倒序）与接口（空库全 0、只统计当前用户、运行中不算、`days` 过滤与非法参数 400）。server 全量 **160 通过 / 1 跳过**。
- 前端新增 4 个单测：三个数字、明细弹窗、空态、错误重试。web 全量 **87 通过**；runner 20 通过（回归）。
- 三端 tsc、server / runner / web build（44.99s）通过；`drizzle-kit generate` 显示 No schema changes（**没有迁移 0008**）；5173 代理下 `/api/usage/summary` 返回 401（到鉴权＝路由与代理生效）；`git diff --check` 与内部信息扫描干净。

## 限制与有意不做

- 不做金额/成本、配额限流、导出 CSV、图表、按模型细分、缓存命中率分析。
- 不接 Langfuse / Galileo：源码里它们只做可选 OTel 监控，不是计费源。
- 不新建 `usage_events` 事件表、不双写：源码需要跨运行时统计才建表，v-code 只有一种 runner，直接查 `conversations` 就够。
- 明细最多 20 轮，明细里的时间用浏览器本地时区显示。
- 失败/取消轮次计入轮次与 token，但不计入耗时；运行中轮次完全不计。

## 与源码的对应

源码是 `usage_events` 表 + `UsageEventRepository.summarizeByUserId` + `/api/conversations/usage/summary` + 工具箱里的 `UsageTabPanel`。v-code 保留了「按用户聚合 → 汇总 + 分组 + 明细」这条主干，把数据源换成已有的 `conversations`、把展示从工具箱移到项目列表页卡片，并裁掉成本字段、事件表与内部观测依赖。
