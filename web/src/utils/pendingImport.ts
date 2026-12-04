/**
 * 首页发起的 Git 导入：列表页轮询到成功后自动打开该项目。
 * 只在 sessionStorage 里记一个 projectId（不含 URL / 凭证），关掉标签页即失效。
 */
const KEY = 'vcode:pending-import-project'

export function readPendingImport(): string | null {
  return sessionStorage.getItem(KEY)
}

export function writePendingImport(projectId: string): void {
  sessionStorage.setItem(KEY, projectId)
}

export function clearPendingImport(): void {
  sessionStorage.removeItem(KEY)
}
