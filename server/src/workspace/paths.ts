import path from 'node:path'

/**
 * 工作区文件的公共规则：路径校验、文本大小上限、列目录时要跳过的目录。
 * 接口层、沙箱实现、版本存档都从这里取值，避免三份清单各写一份。
 */

export const MAX_TEXT_BYTES = 1024 * 1024

export const IGNORE_DIRS = [
  '.git',
  'node_modules',
  '.venv',
  'venv',
  '.next',
  '.nuxt',
  '.output',
  '.cache',
  '.turbo',
  '.vite',
  '.svelte-kit',
  '.angular',
  'coverage',
  '__pycache__',
  'dist',
  'build',
]

// 路径最终会拼进 shell 命令并用单引号包起来，这些字符要么破坏引号，要么会引入新的命令
const UNSAFE_CHARS = /['"`\\$;|&<>*?()\u0000-\u001f]/

/**
 * 把前端传来的路径规范化成 /workspace 下的相对路径。
 * 只做排除（拒绝 ..、绝对路径、shell 元字符），不访问文件系统。
 */
export function normalizeWorkspacePath(input: string): string {
  if (typeof input !== 'string' || !input || input.length > 500) throw new Error('文件路径不合法')
  if (input.includes('..')) throw new Error('文件路径不能包含 ..')
  if (input.startsWith('/') || path.posix.isAbsolute(input)) throw new Error('文件路径必须是相对路径')
  if (UNSAFE_CHARS.test(input)) throw new Error('文件路径包含不允许的字符')
  const normalized = path.posix.normalize(input.replace(/^\.\//, ''))
  if (!normalized || normalized === '.' || normalized === '/' || normalized.startsWith('../')) {
    throw new Error('文件路径不合法')
  }
  return normalized
}

/** 调用前必须先经过 normalizeWorkspacePath */
export function shellQuote(normalizedPath: string): string {
  return `'${normalizedPath}'`
}
