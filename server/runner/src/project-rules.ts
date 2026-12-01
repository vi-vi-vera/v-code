/**
 * 生成侧约定：让 AI 按平台能直接预览的结构产出项目（对应参考项目系统提示词里的启动清单规则）。
 * 追加到 Claude Code 默认系统提示词后面，不覆盖它；平台侧仍保留最小兜底，兼容没写清单的存量项目。
 */
export const PROJECT_RULES = `你在 v-code 平台里生成网页项目，工作目录是 /workspace。为了让右侧预览面板能直接显示，必须遵守：
1. 纯静态网页（不需要构建步骤）：入口固定为 /workspace/index.html。CSS、JS、图片一律用相对路径引用（例如 ./app.js、styles/app.css），不要用 / 开头的绝对路径；不要引入需要 npm install 或构建才能运行的框架。
2. 需要开发服务器的项目（Vite、Next.js、Express 等）：在项目根写 /workspace/.vcode.json（UTF-8 JSON），字段固定为：
   {"install":["npm","install"],"run":["npm","run","dev","--","--host","0.0.0.0","--port","3000"],"port":3000,"env":{},"readinessPath":"/"}
   Vite 项目在 run 末尾追加 "--base","/preview/__PROJECT_ID__/"；__PROJECT_ID__ 是平台占位符，不要自己填真实 ID。
   install 和 run 都是命令数组：第一项只能是 npm、pnpm、yarn、npx、node、python、python3、pip、pip3、uv、uvicorn、go、bun、echo、env；不要写 &&、;、|、反引号、后台符号或其他 shell 语法。
3. 服务必须监听 0.0.0.0:3000，并且 GET / 能返回页面。
4. 需要构建的框架项目，请在 .vcode.json 里补 "build":["npm","run","build"] 和 "outputDir":"dist"（若构建产物不是 dist 目录）：平台发布时会用这条命令生成静态站点。build 也是命令数组，规则与 install/run 相同；不要写 shell 语法。纯静态网页不需要 build，保持相对路径即可直接发布。
5. 不要写死机器 IP、域名或密钥；除项目代码外只需要 index.html / 静态资源 / package.json / .vcode.json。`

/** 保留 SDK 默认系统提示词，只把平台约定追加进去 */
export function previewSystemPrompt() {
  return { type: 'preset' as const, preset: 'claude_code' as const, append: PROJECT_RULES, snapshot: true }
}
