import { relations, sql } from 'drizzle-orm'
import {
  bigserial,
  boolean,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core'

const id = () => uuid('id').primaryKey().defaultRandom()
const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
const updatedAt = () =>
  timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => sql`now()`)

export const users = pgTable('users', {
  id: id(),
  name: text('name').notNull(),
  avatarUrl: text('avatar_url'),
  githubId: text('github_id').unique(),
  createdAt: createdAt(),
})

/** 登录会话：cookie 里只放随机 token，库里存哈希；服务端可随时吊销 */
export const authSessions = pgTable(
  'auth_sessions',
  {
    id: id(),
    tokenHash: text('token_hash').notNull(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [unique('auth_sessions_token_hash_unique').on(t.tokenHash)],
)

/**
 * 项目。对应源码里的 sessions + projects（源码两套并存，这里只保留一张）。
 * 对外接口里的 sessionId 就是这里的 id。
 */
export const projects = pgTable('projects', {
  id: id(),
  ownerId: uuid('owner_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  /** 首页输入的第一句话。聊天页据此自动发出第一条消息（对应源码 sessions.prompt） */
  prompt: text('prompt'),
  pinnedAt: timestamp('pinned_at', { withTimezone: true }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
})

export const threadStatus = pgEnum('thread_status', ['pending', 'active', 'archived'])

/** 线程。对应源码 chat_threads。 */
export const threads = pgTable('threads', {
  id: id(),
  projectId: uuid('project_id')
    .notNull()
    .references(() => projects.id, { onDelete: 'cascade' }),
  title: text('title').notNull().default('新对话'),
  runtime: text('runtime').notNull().default('claude'),
  status: threadStatus('status').notNull().default('active'),
  /** 续接指针：上一轮结束时 Claude 的 sessionId，下一轮用它 resume。对应源码 provider_thread_id。 */
  providerThreadId: text('provider_thread_id'),
  currentConversationId: uuid('current_conversation_id'),
  lastMessageAt: timestamp('last_message_at', { withTimezone: true }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
})

export const conversationStatus = pgEnum('conversation_status', [
  'running',
  'completed',
  'failed',
  'cancelled',
])

/** 一轮对话：用户发一条消息到 AI 回复结束。 */
export const conversations = pgTable(
  'conversations',
  {
    id: id(),
    threadId: uuid('thread_id')
      .notNull()
      .references(() => threads.id, { onDelete: 'cascade' }),
    /** 发起人。对应源码 conversations.user_id。 */
    userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
    status: conversationStatus('status').notNull().default('running'),
    model: text('model').notNull(),
    /** 这一轮实际使用的 Claude sessionId。对应源码 agent_session_id。 */
    agentSessionId: text('agent_session_id'),
    error: text('error'),
    inputTokens: integer('input_tokens'),
    outputTokens: integer('output_tokens'),
    cacheReadTokens: integer('cache_read_tokens'),
    createdAt: createdAt(),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
  },
  (t) => [index('idx_conversations_thread_created').on(t.threadId, t.createdAt)],
)

export const messageRole = pgEnum('message_role', ['user', 'assistant'])

/**
 * 消息。parts 是 Vercel AI SDK 的 UIMessage parts（工具 part 为 tool-{工具名}），
 * 与前端 useChat 内存里的结构一致，读出来可以直接交给前端。
 * seq 在一轮（conversation）内从 1 开始编号，与源码 sequence_number 一致。
 */
export const messages = pgTable(
  'messages',
  {
    id: id(),
    conversationId: uuid('conversation_id')
      .notNull()
      .references(() => conversations.id, { onDelete: 'cascade' }),
    role: messageRole('role').notNull(),
    parts: jsonb('parts').notNull(),
    seq: integer('seq').notNull(),
    traceId: text('trace_id'),
    metadata: jsonb('metadata'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [unique('messages_conversation_seq_unique').on(t.conversationId, t.seq)],
)

/**
 * Claude Agent SDK 的会话记录，一行一条（SessionStoreEntry）。结构与源码同名表一致。
 * 沙箱里的 runner 通过 SDK 的 sessionStore 接口，在运行过程中把记录持续写进来；
 * 下一轮开始前再从这里读回去。沙箱随时可以销毁，AI 的“记忆”以这张表为准。
 *
 * 作用域（project_id, thread_id）来自签名 token，runner 无法越权读写别的线程。
 * key 的其余部分（claude_project_key / claude_session_id / claude_subpath）由 SDK 决定。
 */
export const versionStatus = pgEnum('version_status', ['ready', 'failed'])
export const versionChangeType = pgEnum('version_change_type', ['added', 'modified', 'deleted'])

/**
 * 一轮对话结束后的文件存档（对应源码 versions 表）。
 * 源码把 tar.gz 放到对象存储，v-code 先存进数据库（base64 文本），量少时更省事；
 * 只在一轮正常结束时生成；打包失败时留一条 failed 记录便于界面提示。
 */
export const versions = pgTable(
  'versions',
  {
    id: id(),
    conversationId: uuid('conversation_id')
      .notNull()
      .references(() => conversations.id, { onDelete: 'cascade' }),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    /** 同一项目里上一条 ready 存档，作为默认 diff 的左边；首版为 null */
    parentVersionId: uuid('parent_version_id'),
    /** 一轮耗时，源码 versions.duration */
    durationMs: integer('duration_ms').notNull().default(0),
    filesCount: integer('files_count').notNull().default(0),
    /** tar.gz 解压前的总字节数 */
    totalSize: integer('total_size').notNull().default(0),
    /** base64 编码的 tar.gz；failed 时为空串 */
    archive: text('archive').notNull().default(''),
    status: versionStatus('status').notNull().default('ready'),
    /** 与 parent 的差异是否已算好并写入 versionFileChanges */
    diffReady: boolean('diff_ready').notNull().default(false),
    failureReason: text('failure_reason'),
    createdAt: createdAt(),
  },
  (t) => [
    unique('versions_conversation_unique').on(t.conversationId),
    index('idx_versions_project_created').on(t.projectId, t.createdAt),
  ],
)

/** 一条存档相对 parent 的逐文件差异（对应源码 file_changes 表，去掉 renamed/hunks） */
export const versionFileChanges = pgTable(
  'version_file_changes',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    versionId: uuid('version_id')
      .notNull()
      .references(() => versions.id, { onDelete: 'cascade' }),
    path: text('path').notNull(),
    changeType: versionChangeType('change_type').notNull(),
    /** 二进制或超大文件不存正文，只给统计 */
    oldContent: text('old_content'),
    newContent: text('new_content'),
    linesAdded: integer('lines_added').notNull().default(0),
    linesDeleted: integer('lines_deleted').notNull().default(0),
    isBinary: boolean('is_binary').notNull().default(false),
    tooLarge: boolean('too_large').notNull().default(false),
    createdAt: createdAt(),
  },
  (t) => [index('idx_version_file_changes_version').on(t.versionId)],
)

export const deploymentStatus = pgEnum('deployment_status', ['building', 'success', 'failed', 'offline'])

/**
 * 静态网站发布记录（对应源码 deployment_records 的精简版）。
 * hash 按项目派生且固定，所以重新部署生成新记录但访问地址不变；
 * 静态反代取同项目最新的 success 记录，下线只改状态不删历史。
 */
export const deployments = pgTable(
  'deployments',
  {
    id: id(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    /** 站点标识，按 projectId 派生，重新部署不变 */
    hash: text('hash').notNull(),
    /** 同源路径，例如 /deploy/ab12cd34ef56/ */
    url: text('url').notNull(),
    status: deploymentStatus('status').notNull().default('building'),
    fileCount: integer('file_count').notNull().default(0),
    totalSize: integer('total_size').notNull().default(0),
    buildCommand: text('build_command'),
    outputDir: text('output_dir'),
    error: text('error'),
    createdAt: createdAt(),
    completedAt: timestamp('completed_at', { withTimezone: true }),
  },
  (t) => [
    index('idx_deployments_project_created').on(t.projectId, t.createdAt),
    index('idx_deployments_hash_status').on(t.hash, t.status),
  ],
)

/** 一次发布的构建产物，逐文件存进数据库（不引对象存储） */
export const deploymentFiles = pgTable(
  'deployment_files',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    deploymentId: uuid('deployment_id')
      .notNull()
      .references(() => deployments.id, { onDelete: 'cascade' }),
    /** 相对产物根目录的路径，例如 assets/index-abc.js */
    path: text('path').notNull(),
    /** 二进制也保留：base64 编码的原始字节 */
    content: text('content').notNull(),
    mime: text('mime').notNull(),
    size: integer('size').notNull(),
  },
  (t) => [unique('deployment_files_deployment_path_unique').on(t.deploymentId, t.path)],
)

export const claudeSessionEntries = pgTable(
  'claude_session_entries',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    threadId: uuid('thread_id')
      .notNull()
      .references(() => threads.id, { onDelete: 'cascade' }),
    claudeProjectKey: text('claude_project_key').notNull(),
    claudeSessionId: text('claude_session_id').notNull(),
    /** 子记录路径（例如子 agent 的记录）；主记录为 null */
    claudeSubpath: text('claude_subpath'),
    /** claude_subpath 的非空版本（null 记为 ''），用于唯一索引 */
    claudeSubpathKey: text('claude_subpath_key').notNull().default(''),
    /** 记录自带的 uuid，用于去重：SDK 重试 append 时同一条不会写两次 */
    entryUuid: text('entry_uuid'),
    entry: jsonb('entry').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    index('idx_claude_session_entries_scope_key').on(
      t.projectId,
      t.threadId,
      t.claudeProjectKey,
      t.claudeSessionId,
      t.claudeSubpath,
      t.id,
    ),
    uniqueIndex('uq_claude_session_entries_entry_uuid')
      .on(t.projectId, t.threadId, t.claudeProjectKey, t.claudeSessionId, t.claudeSubpathKey, t.entryUuid)
      .where(sql`${t.entryUuid} is not null`),
  ],
)

/** 用户安装的 MCP 连接器。与项目无关，同一用户的所有项目共用（对应源码 user_mcp_installations）。 */
export const mcpInstallations = pgTable(
  'mcp_installations',
  {
    id: id(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    /** 内置目录 id；自定义安装为 null */
    catalogId: text('catalog_id'),
    /** 同时作为传给 SDK 的 mcpServers 键名，会出现在 mcp__{name}__{tool} 工具名里 */
    name: text('name').notNull(),
    command: text('command').notNull(),
    args: jsonb('args').$type<string[]>().notNull(),
    env: jsonb('env').$type<Record<string, string>>().notNull(),
    /** 与源码一致：软删，installed / uninstalled */
    status: text('status').notNull().default('installed'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('mcp_installations_user_name_unique').on(t.userId, t.name),
    index('idx_mcp_installations_user_status').on(t.userId, t.status),
  ],
)

/** 用户安装的 Skill。正文是安装时从内置目录复制的 SKILL.md 快照，运行时不再依赖目录。 */
export const skillInstallations = pgTable(
  'skill_installations',
  {
    id: id(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    skillId: text('skill_id').notNull(),
    name: text('name').notNull(),
    content: text('content').notNull(),
    status: text('status').notNull().default('installed'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('skill_installations_user_skill_unique').on(t.userId, t.skillId),
    index('idx_skill_installations_user_status').on(t.userId, t.status),
  ],
)

/** 第 15 步：Git 导入任务。项目先建成，clone 在后台跑，前端按状态轮询；失败保留项目。 */
export const importJobStatus = pgEnum('import_job_status', ['pending', 'running', 'success', 'failed'])

export const projectImportJobs = pgTable(
  'project_import_jobs',
  {
    id: id(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    /** 只存公开仓库 URL，不放任何凭证 */
    sourceUrl: text('source_url').notNull(),
    branch: text('branch'),
    status: importJobStatus('status').notNull().default('pending'),
    error: text('error'),
    startedAt: timestamp('started_at', { withTimezone: true }),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    index('idx_project_import_jobs_project_created').on(t.projectId, t.createdAt),
    uniqueIndex('unique_active_project_import_job')
      .on(t.projectId)
      .where(sql`${t.status} in ('pending', 'running')`),
  ],
)

// 关系声明：只影响 drizzle 的关联查询（with: {...}），不改变数据库结构
export const threadsRelations = relations(threads, ({ one }) => ({
  project: one(projects, { fields: [threads.projectId], references: [projects.id] }),
}))

export const conversationsRelations = relations(conversations, ({ one }) => ({
  thread: one(threads, { fields: [conversations.threadId], references: [threads.id] }),
}))
