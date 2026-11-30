/**
 * 沙箱：每个项目一个隔离的运行环境，AI 和用户代码都在里面执行。
 *
 * 业务代码只依赖这个接口，不直接使用 Docker。
 * 首版实现是 DockerSandboxProvider；以后接入 OpenSandbox 时，只需要新增一个实现。
 */

export type SandboxInfo = {
  id: string
  projectId: string
  status: 'running' | 'stopped'
}

export type ExecChunk =
  | { type: 'stdout'; data: string }
  | { type: 'stderr'; data: string }
  | { type: 'exit'; code: number }

export type ExecOptions = {
  cwd?: string
  env?: Record<string, string>
  /** 写入命令标准输入的内容，写完即关闭输入。用于传递较长或不宜出现在命令行里的数据。 */
  stdin?: string
  signal?: AbortSignal
}

/** 工作区里的一个文件；path 是相对 /workspace 的路径 */
export type WorkspaceFile = { path: string; size: number }

/** 文本文件读取结果：超过 1MB 只返回前 1MB，truncated 为 true */
export type WorkspaceFileContent = { content: string; size: number; truncated: boolean }

export interface SandboxProvider {
  /** 为项目获取一个运行中的沙箱：已有就复用（停了会重新启动），没有就新建。 */
  ensure(projectId: string): Promise<SandboxInfo>

  get(projectId: string): Promise<SandboxInfo | null>

  /** 执行一条 shell 命令，边执行边返回输出，最后返回退出码。 */
  exec(projectId: string, command: string, options?: ExecOptions): AsyncIterable<ExecChunk>

  /** 删除沙箱，连同里面的文件。 */
  remove(projectId: string): Promise<void>

  /** 列出工作区里的文件（已排除依赖/构建目录），路径相对 /workspace */
  listFiles(projectId: string): Promise<WorkspaceFile[]>

  /** 读一个文本文件；二进制文件拒绝，超过 1MB 只返回前 1MB */
  readFile(projectId: string, filePath: string): Promise<WorkspaceFileContent>

  /** 写文本文件；内容走 stdin，不拼进命令行 */
  writeFile(projectId: string, filePath: string, content: string): Promise<void>

  /** 删除一个文件（目录不删） */
  deleteFile(projectId: string, filePath: string): Promise<void>

  /** 容器在 Docker 网络里的 IP；平台用它把预览请求反代到沙箱里的 dev server */
  inspectAddress(projectId: string): Promise<string | null>
}

export class SandboxNotFoundError extends Error {
  constructor(projectId: string) {
    super(`sandbox not found for project ${projectId}`)
  }
}
