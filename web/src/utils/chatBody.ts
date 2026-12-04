import { useToolsStore } from '@/stores/toolsStore'

type PromptMessage = { parts?: Array<{ type: string; text?: string }> }

/**
 * 发送前拼请求体。抽成纯函数方便单测：
 * 勾选的工具只在非空时带上，字段名与源码 selectedSkillIds / selectedMcpInstallationIds 一致。
 */
export function buildChatBody(id: string, messages: PromptMessage[]) {
  const [sessionId, threadId] = id.split(';')
  const last = messages[messages.length - 1]
  const prompt = (last?.parts ?? [])
    .flatMap((part) => (part.type === 'text' && typeof part.text === 'string' ? [part.text] : []))
    .join('\n')
  const { selectedMcpInstallationIds, selectedSkillIds } = useToolsStore.getState()
  return {
    body: {
      sessionId,
      prompt,
      ...(threadId ? { threadId } : {}),
      ...(selectedMcpInstallationIds.length ? { selectedMcpInstallationIds } : {}),
      ...(selectedSkillIds.length ? { selectedSkillIds } : {}),
    },
  }
}
