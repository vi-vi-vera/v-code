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

export interface SandboxProvider {
  /** 为项目获取一个运行中的沙箱：已有就复用（停了会重新启动），没有就新建。 */
  ensure(projectId: string): Promise<SandboxInfo>

  get(projectId: string): Promise<SandboxInfo | null>

  /** 执行一条 shell 命令，边执行边返回输出，最后返回退出码。 */
  exec(projectId: string, command: string, options?: ExecOptions): AsyncIterable<ExecChunk>

  /** 删除沙箱，连同里面的文件。 */
  remove(projectId: string): Promise<void>
}

export class SandboxNotFoundError extends Error {
  constructor(projectId: string) {
    super(`sandbox not found for project ${projectId}`)
  }
}
