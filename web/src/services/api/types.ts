import type { UIMessage } from 'ai'

/** 后端统一响应格式（与源码 APIResponse 一致） */
export type APIResponse<T> = { code: number; status: 'success' | 'error'; message?: string; data: T }

/** 请求失败时抛出的错误（与源码 APIError 一致：code 为后端 code 或 TIMEOUT / NETWORK_ERROR / HTTP_ERROR） */
export class APIError extends Error {
  constructor(
    message: string,
    readonly code?: string,
    readonly status?: number,
    readonly details?: unknown,
  ) {
    super(message)
    this.name = 'APIError'
  }
}

/** 任意接口返回 401 时广播这个事件，让 App 切回登录页 */
export const UNAUTHORIZED_EVENT = 'vcode:unauthorized'

/** 当前登录用户（GitHub 的 id 存在后端，前端只拿展示用的字段） */
export type AuthUser = { id: string; name: string; avatarUrl: string | null }

/** 第 10b 步实时预览状态（URL 由后端下发） */
export type PreviewState = {
  status: 'stopped' | 'starting' | 'running' | 'error'
  port: number
  url: string
  entry: string
  error: string | null
}

/** 第 12a 步静态网站发布记录 */
export type DeploymentStatus = 'building' | 'success' | 'failed' | 'offline'
export type DeploymentInfo = {
  id: string
  projectId: string
  hash: string
  url: string
  status: DeploymentStatus
  fileCount: number
  totalSize: number
  buildCommand: string | null
  outputDir: string | null
  error: string | null
  createdAt: string
  completedAt: string | null
}
/** 一键发布立刻返回 building 记录，构建在后台跑 */
export type StartDeployment = { deploymentId: string; hash: string; url: string; status: 'building' }
export type DeploymentList = {
  deployments: DeploymentInfo[]
  hash: string
  url: string
  activeDeploymentId: string | null
}

/** 第 10a 步工作区文件（路径相对沙箱的 /workspace） */
export type WorkspaceFile = { path: string; size: number }
export type WorkspaceFileContent = { path: string; content: string; size: number; truncated: boolean }
export type SyncFilesResult = {
  syncedFiles: number
  failedFiles: number
  deletedFiles: number
  failedDeletes: number
  errors: { path: string; error: string }[]
}

export type ImportStatus = 'pending' | 'running' | 'success' | 'failed'

export type ProjectSummary = {
  projectId: string
  sessionId: string
  name: string
  isPinned: boolean
  pinnedAt: string | null
  createdAt: string
  updatedAt: string
  /** 最近一次 Git 导入任务的状态；普通项目没有这两个字段 */
  importStatus?: ImportStatus | null
  importError?: string | null
}

export type ImportRepoResult = { project: ProjectSummary; jobId: string; status: ImportStatus }

export type ProjectListResponse = { projects: ProjectSummary[]; count: number; total: number; limit: number; offset: number }

export type ChatThread = {
  threadId: string
  title: string
  status: 'pending' | 'active' | 'archived'
  lastMessageAt: string | null
  createdAt: string
}

/** 消息 metadata：start 块带 conversationId/sessionId，finish 块带 conversationId/threadId */
export type ChatMessageMetadata = { conversationId?: string; sessionId?: string; threadId?: string; model?: string }
export type ChatMessage = UIMessage<ChatMessageMetadata>

export type PersistedMessage = {
  id: string
  messageId: string
  role: 'user' | 'assistant'
  parts: ChatMessage['parts']
  metadata: ChatMessageMetadata | null
  createdAt: string
}

/** 一轮正常结束后给沙箱文件拍的存档（对应源码 versions 表 / CheckpointCard） */
export type Checkpoint = {
  versionId: string
  durationMs: number
  filesCount: number
  totalSize: number
  status: 'ready' | 'failed'
  failureReason: string | null
}

/** 版本历史列表里的一行（对应源码 VersionInfo 的精简版） */
export type VersionInfo = {
  versionId: string
  conversationId: string
  parentVersionId: string | null
  status: 'ready' | 'failed'
  filesCount: number
  totalSize: number
  durationMs: number
  diffReady: boolean
  failureReason: string | null
  createdAt: string
  /** 这一轮用户说的第一句话 */
  title: string
}

export type VersionListResponse = { versions: VersionInfo[] }

/** 差异结果里的一个文件；index 模式只给统计，file 模式才带正文 */
export type VersionDiffFile = {
  filePath: string
  changeType: 'added' | 'modified' | 'deleted'
  linesAdded: number
  linesDeleted: number
  isBinary: boolean
  tooLarge: boolean
  oldContent: string | null
  newContent: string | null
}

export type VersionDiffResult = {
  source: 'database' | 'archive'
  mode: 'index' | 'file'
  fromVersionId: string | null
  files: VersionDiffFile[]
  stats: { filesChanged: number; insertions: number; deletions: number }
}

export type Conversation = {
  conversationId: string
  threadId: string
  status: 'running' | 'completed' | 'failed' | 'cancelled'
  error: string | null
  messages: PersistedMessage[]
  /** 整轮起止时间；没有存档时用它兜底显示耗时 */
  createdAt: string
  finishedAt: string | null
  checkpoint: Checkpoint | null
}

export type StreamStatus = { hasActiveStream: false } | { hasActiveStream: true; conversationId: string; threadId: string }

export type InitialPromptState = { hasPrompt: boolean; autoSend: boolean; reason: string }

/** GET /api/sessions/:id 的返回（项目即 session） */
export type Session = ProjectSummary & {
  prompt: string | null
  initialPromptState: InitialPromptState
  activeThreadId: string | null
  currentThread: ChatThread | null
  chatThreads: ChatThread[]
  conversations: Conversation[]
  streamStatus: StreamStatus
}

// ---------- 第 13b 步：用户级 MCP / Skill 工具 ----------

export type McpCatalogItem = {
  catalogId: string
  name: string
  description: string
  command: string
  args: string[]
}

export type SkillCatalogItem = {
  skillId: string
  name: string
  description: string
}

export type InstalledMcp = {
  installationId: string
  catalogId: string | null
  name: string
  command: string
  args: string[]
  env: Record<string, string>
  createdAt: string
}

export type InstalledSkill = {
  installationId: string
  skillId: string
  name: string
  createdAt: string
}

export type CustomMcpInput = {
  name: string
  command: string
  args: string[]
  env: Record<string, string>
}

// ---------- 第 14 步：用量统计 ----------

export type UsageTotals = {
  turns: number
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  durationMs: number
}

export type UsageByProject = UsageTotals & { projectId: string; projectName: string }

export type UsageRecentTurn = {
  conversationId: string
  projectId: string
  projectName: string
  status: string
  model: string
  createdAt: string
  durationMs: number
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
}

export type UsageSummary = {
  totals: UsageTotals
  byProject: UsageByProject[]
  recent: UsageRecentTurn[]
}
