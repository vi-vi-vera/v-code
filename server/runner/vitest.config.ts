import { defineConfig } from 'vitest/config'

// runner 的单元测试不需要数据库，单独配置，避免继承上级 server 的 vitest.config.ts
export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
  },
})
