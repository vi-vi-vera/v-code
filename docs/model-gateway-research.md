# 模型网关调研

> 调研时间：2026-11-27。地址、模型名、价格来自当天搜索到的官方文档或第三方整理，变化很快，**接入前以官方文档为准**。

## 1. 我们需要什么样的网关

沙箱里的 runner 使用 Claude Agent SDK，它只会说 **Anthropic Messages 协议**：向 `{地址}/v1/messages` 发请求。所以需要找的是**提供 Anthropic 兼容接口**的服务。

接入方式只有三个环境变量，代码不用改：

```
ANTHROPIC_BASE_URL    服务商地址（不带 /v1，SDK 会自己拼 /v1/messages）
ANTHROPIC_AUTH_TOKEN  服务商的 key（以 Authorization: Bearer 头发送）
ANTHROPIC_MODEL       模型名
```

一个网关能否用于本项目，需要满足：

| 要求 | 原因 |
|---|---|
| 支持 `/v1/messages` | SDK 只调用这个接口 |
| 支持流式输出（`stream: true`） | 前端要逐字显示 |
| 支持工具调用（`tools` / `tool_use`） | AI 读写文件、执行命令全靠工具 |
| 支持按量付费、允许接入自己的后端 | 平台属于“应用后端”，见下方第 4 节 |

## 2. 三类选择

### 2.1 模型厂商自带的 Anthropic 兼容地址

注册后就能拿到 key，最简单。

| 厂商 | ANTHROPIC_BASE_URL | 说明 |
|---|---|---|
| DeepSeek | `https://api.deepseek.com/anthropic` | 国内直连，按量付费，价格低；官方有 Claude Code 接入文档。部分字段（如 `cache_control`）会被忽略 |
| 智谱 GLM（国内站） | `https://open.bigmodel.cn/api/anthropic` | 国内直连；国际站为 `https://api.z.ai/api/anthropic` |
| Kimi、MiniMax、阶跃星辰等 | 各家文档给出 | 注意区分“编程套餐地址”和“按量付费地址” |

### 2.2 聚合平台

一个 key 可以调用多家模型。

| 平台 | ANTHROPIC_BASE_URL | 说明 |
|---|---|---|
| OpenRouter | `https://openrouter.ai/api` | 可以使用**真正的 Claude 模型**，也能用 GPT、DeepSeek 等；官方文档专门写了 Agent SDK 的接入方式。需要海外支付方式充值 |

### 2.3 自建网关

网关本身不提供模型，作用是统一管理多个上游 key、多个用户，并负责计费和限流。

| 项目 | 说明 |
|---|---|
| LiteLLM | 开源（Python），支持 100 多家模型，可以把其他协议转换成 Anthropic 协议 |
| new-api | 开源（Go），有中文管理后台，Docker 一键部署，原生支持 Claude Messages 格式 |

个人开发阶段不需要自建。等到第 7 步“平台部署”、有多个用户时再考虑。

## 3. 推荐

| 场景 | 推荐 |
|---|---|
| 先跑通流程、成本最低 | DeepSeek 按量付费 |
| 效果最好 | OpenRouter + Claude 模型 |
| 多用户、需要统一管理 | 自建 new-api 或 LiteLLM，上游接上面任一家 |

## 4. 需要注意的坑

1. **编程套餐不能用在平台上。** 智谱、通义千问、Kimi、MiniMax 等的 “Coding Plan” 月费套餐，条款要求只能在 Claude Code 这类编程工具里**交互使用**；阿里云明确禁止用于脚本和应用后端，违规可能被封号。我们的平台属于应用后端，必须使用**按量付费**的 key 和地址。
2. **地址不要带 `/v1`。** SDK 会自己拼 `/v1/messages`，多写一层会返回 404。
3. **非 Claude 模型效果会打折扣。** SDK 的系统提示词和工具定义是按 Claude 调优的。其他模型能跑，但在复杂任务上出错率更高。
4. **模型名识别。** SDK 不认识非 Claude 模型名时，会在 stderr 打出 `unrecognized_model` 告警（例如生成会话标题这类辅助请求），但不影响主流程。
5. **thinking 签名问题。** 如果网关在同一会话里把请求分给不同后端（例如 Claude 和非 Claude 混用），续接会话时可能报 `Invalid signature in thinking block`。同一会话应固定使用同一个模型和后端。

## 5. 本项目的验证方法

接入一个新网关时，按以下顺序确认：

1. **连通性**：不带 key 请求 `{地址}/v1/messages`，返回 401 说明网络通、地址对。
2. **协议支持**：带 key 发一个最小请求，返回 200 且响应体里有 `content` 数组。
3. **流式与工具**：请求里带上 `stream: true` 和 `tools`，响应中能看到 `content_block_delta` 和 `tool_use`。
4. **端到端**：配置好 `server/.env` 后执行
   ```bash
   pnpm agent:try "用 node 写一个打印 1 到 5 的脚本并运行它"
   RUN_LLM_TESTS=1 ./node_modules/.bin/vitest run test/agent.e2e.test.ts
   ```

开发过程中，我们用一个兼容 Anthropic 协议的内部网关完成了以上 4 步验证：流式输出、思考过程、工具调用都正常工作。
