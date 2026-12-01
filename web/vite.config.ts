/// <reference types="vitest/config" />
import { fileURLToPath } from 'node:url'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig, loadEnv } from 'vite'

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '')
  return {
    plugins: [react(), tailwindcss()],
    resolve: {
      alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
    },
    server: {
      host: '0.0.0.0',
      port: 5173,
      proxy: {
        '/api': env.API_PROXY_TARGET ?? 'http://localhost:4000',
        // 预览 iframe 也是同源路径，本地开发时一并转给后端反代
        '/preview': env.API_PROXY_TARGET ?? 'http://localhost:4000',
        // 已发布的静态站点（对外公开，不需要登录）
        '/deploy': env.API_PROXY_TARGET ?? 'http://localhost:4000',
      },
    },
    test: {
      environment: 'jsdom',
      setupFiles: ['./src/test-setup.ts'],
    },
  }
})
