import { buildURL } from './baseClient'

/** 对话接口（与源码 agentAPI.getChatUrl 一致）。返回 SSE 流，由 AI SDK 的 DefaultChatTransport 直接消费 */
export const agentAPI = {
  getChatUrl: () => buildURL('/api/agent/sandbox/chat'),
}
