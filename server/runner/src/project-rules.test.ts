import { describe, expect, it } from 'vitest'
import { PROJECT_RULES, previewSystemPrompt } from './project-rules.js'

describe('项目生成规则', () => {
  it('保留默认系统提示词，只追加平台约定', () => {
    expect(previewSystemPrompt()).toMatchObject({ type: 'preset', preset: 'claude_code', snapshot: true })
    expect(previewSystemPrompt().append).toBe(PROJECT_RULES)
  })

  it('规则覆盖静态入口、相对路径、清单模板与占位符', () => {
    for (const keyword of ['index.html', './app.js', '.vcode.json', '__PROJECT_ID__', '0.0.0.0']) {
      expect(PROJECT_RULES).toContain(keyword)
    }
  })
})
