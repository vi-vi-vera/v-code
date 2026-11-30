import { Router } from 'express'
import { z } from 'zod'
import type { ChatService } from '../agent/chat.js'
import type { Db } from '../db/client.js'
import { HttpError, parseBody, sendSuccess } from '../http.js'
import type { SandboxProvider } from '../sandbox/types.js'
import { MAX_TEXT_BYTES, normalizeWorkspacePath } from '../workspace/paths.js'
import { assertProjectIdle, findOwnProject } from './projects.js'

/**
 * 工作区文件接口，路径与源码一致（sessionId 就是 projectId）：
 *   POST /api/workspaces/files/list   列文件树（平铺的路径 + 大小，前端自己组树）
 *   POST /api/workspaces/files/read   读单个文本文件
 *   POST /api/workspaces/files/sync   批量保存 / 删除
 *
 * 源码还有本地磁盘 / COS 两套数据源和 delete 整个工作区；v-code 只有沙箱，
 * 删除整个工作区已有 DELETE /api/sessions/:id，这里不重复。
 */

const sessionBody = z.object({ sessionId: z.uuid() })
const readBody = sessionBody.extend({ path: z.string().min(1).max(500) })
const syncBody = sessionBody
  .extend({
    files: z.record(z.string(), z.string()).optional(),
    deletedPaths: z.array(z.string()).optional(),
  })
  .refine((v) => Object.keys(v.files ?? {}).length > 0 || (v.deletedPaths?.length ?? 0) > 0, {
    message: '没有要保存或删除的文件',
  })

const MAX_SYNC_FILES = 50

function badRequest(err: unknown): never {
  if (err instanceof HttpError) throw err
  throw new HttpError(400, err instanceof Error ? err.message : String(err))
}

/** 路径规则在底层是普通 Error，接口层统一转成 400 */
function safePath(input: string): string {
  try {
    return normalizeWorkspacePath(input)
  } catch (err) {
    badRequest(err)
  }
}

export function createWorkspacesRouter(db: Db, sandbox: SandboxProvider, chat: ChatService) {
  const router = Router()

  router.post('/files/list', async (req, res) => {
    const { sessionId } = parseBody(sessionBody, req.body ?? {})
    const project = await findOwnProject(db, req.userId, sessionId)
    try {
      sendSuccess(res, { sessionId: project.id, files: await sandbox.listFiles(project.id) })
    } catch (err) {
      badRequest(err)
    }
  })

  router.post('/files/read', async (req, res) => {
    const { sessionId, path } = parseBody(readBody, req.body ?? {})
    const project = await findOwnProject(db, req.userId, sessionId)
    const filePath = safePath(path)
    try {
      sendSuccess(res, { path: filePath, ...(await sandbox.readFile(project.id, filePath)) })
    } catch (err) {
      badRequest(err)
    }
  })

  router.post('/files/sync', async (req, res) => {
    const { sessionId, files, deletedPaths } = parseBody(syncBody, req.body ?? {})
    const project = await findOwnProject(db, req.userId, sessionId)

    // 整批路径先校验完再动手，任何一个不合法就整批拒绝，避免只写了一半
    const writes = Object.entries(files ?? {}).map(([p, content]) => ({ path: safePath(p), content }))
    const deletes = (deletedPaths ?? []).map((p) => safePath(p))
    if (writes.length + deletes.length > MAX_SYNC_FILES) throw new HttpError(400, '一次最多保存 50 个文件')
    if (writes.some((f) => Buffer.byteLength(f.content, 'utf8') > MAX_TEXT_BYTES)) {
      throw new HttpError(400, '单个文件不能超过 1MB')
    }

    // AI 正在同一个沙箱里写文件时不允许人工保存，避免互相覆盖
    await assertProjectIdle(db, chat, project.id)

    try {
      await sandbox.ensure(project.id)
    } catch (err) {
      badRequest(err)
    }

    const result = {
      syncedFiles: 0,
      failedFiles: 0,
      deletedFiles: 0,
      failedDeletes: 0,
      errors: [] as { path: string; error: string }[],
    }
    // 与源码一致：单个文件失败不中断整批，最后把失败项列出来
    for (const file of writes) {
      try {
        await sandbox.writeFile(project.id, file.path, file.content)
        result.syncedFiles++
      } catch (err) {
        result.failedFiles++
        result.errors.push({ path: file.path, error: err instanceof Error ? err.message : String(err) })
      }
    }
    for (const filePath of deletes) {
      try {
        await sandbox.deleteFile(project.id, filePath)
        result.deletedFiles++
      } catch (err) {
        result.failedDeletes++
        result.errors.push({ path: filePath, error: err instanceof Error ? err.message : String(err) })
      }
    }
    sendSuccess(res, result)
  })

  return router
}
