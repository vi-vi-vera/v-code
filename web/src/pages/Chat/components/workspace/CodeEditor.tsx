import Editor, { type OnMount } from '@monaco-editor/react'
import { useRef } from 'react'

const LANGUAGES: Record<string, string> = {
  ts: 'typescript',
  tsx: 'typescript',
  js: 'javascript',
  jsx: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  json: 'json',
  css: 'css',
  scss: 'scss',
  less: 'less',
  html: 'html',
  vue: 'html',
  md: 'markdown',
  py: 'python',
  go: 'go',
  rs: 'rust',
  java: 'java',
  sql: 'sql',
  yml: 'yaml',
  yaml: 'yaml',
  sh: 'shell',
  xml: 'xml',
}

export function languageFromPath(path: string) {
  const ext = path.split('.').pop()?.toLowerCase() ?? ''
  return LANGUAGES[ext] ?? 'plaintext'
}

type Props = {
  value: string
  language: string
  onChange: (value: string) => void
  onSave: () => void
}

/** 代码编辑区：内容由父组件持有，Ctrl/Cmd+S 保存（对应源码 CodeEditor + MonacoEditor） */
export function CodeEditor({ value, language, onChange, onSave }: Props) {
  const saveRef = useRef(onSave)
  saveRef.current = onSave

  const handleMount: OnMount = (editor, monaco) => {
    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => saveRef.current())
  }

  return (
    <Editor
      height="100%"
      theme="vs"
      language={language}
      value={value}
      onChange={(next) => onChange(next ?? '')}
      onMount={handleMount}
      loading={<p className="p-3 text-xs text-muted-foreground">编辑器加载中…</p>}
      options={{
        minimap: { enabled: false },
        fontSize: 13,
        automaticLayout: true,
        scrollBeyondLastLine: false,
        tabSize: 2,
      }}
    />
  )
}
