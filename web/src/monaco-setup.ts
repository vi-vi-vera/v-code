import { loader } from '@monaco-editor/react'
import * as monaco from 'monaco-editor'
// monaco-editor 0.58 的 package exports 会把子路径映射到 esm/vs/*.js，
// 所以这里不带 esm/vs 前缀（写全路径反而会被解析两次而找不到文件）
import editorWorker from 'monaco-editor/editor/editor.worker?worker'
import jsonWorker from 'monaco-editor/language/json/json.worker?worker'
import cssWorker from 'monaco-editor/language/css/css.worker?worker'
import htmlWorker from 'monaco-editor/language/html/html.worker?worker'
import tsWorker from 'monaco-editor/language/typescript/ts.worker?worker'

/**
 * @monaco-editor/react 默认从外部 CDN 加载编辑器，这里改成用本地打包的 monaco-editor，
 * 并把语法检查用的 worker 交给 Vite 打包（?worker）。
 */
;(self as typeof self & { MonacoEnvironment?: { getWorker(id: string, label: string): Worker } }).MonacoEnvironment = {
  getWorker(_id, label) {
    if (label === 'json') return new jsonWorker()
    if (label === 'css' || label === 'scss' || label === 'less') return new cssWorker()
    if (label === 'html' || label === 'handlebars' || label === 'razor') return new htmlWorker()
    if (label === 'typescript' || label === 'javascript') return new tsWorker()
    return new editorWorker()
  },
}

loader.config({ monaco })
