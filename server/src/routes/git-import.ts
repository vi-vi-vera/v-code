import { Router } from 'express'
import { z } from 'zod'
import type { Db } from '../db/client.js'
import { projectImportJobs, projects } from '../db/schema.js'
import { repoNameFrom, startImportJob, validateBranch, validateRepoUrl } from '../git/import.js'
import { HttpError, parseBody, sendSuccess } from '../http.js'
import type { SandboxProvider } from '../sandbox/types.js'
import { formatProject } from './projects.js'

/**
 * POST /api/projects/import-git
 * 方案 B：立即建项目 + pending 任务并返回 202，clone 在后台跑；前端按列表里的 importStatus 轮询。
 */
export function createGitImportRouter(db: Db, sandbox: SandboxProvider) {
  const router = Router()
  const bodySchema = z.object({
    url: z.string().trim().min(1).max(300),
    branch: z.string().trim().max(200).optional(),
    name: z.string().trim().min(1).max(100).optional(),
  })

  router.post('/import-git', async (req, res) => {
    const body = parseBody(bodySchema, req.body ?? {})
    const url = validateRepoUrl(body.url)
    const branch = validateBranch(body.branch) ?? null
    const name = body.name || repoNameFrom(url)

    const [project] = await db.insert(projects).values({ ownerId: req.userId, name }).returning()
    if (!project) throw new HttpError(500, '创建项目失败')
    const [job] = await db
      .insert(projectImportJobs)
      .values({ projectId: project.id, sourceUrl: url, branch })
      .returning()
    if (!job) throw new HttpError(500, '创建导入任务失败')

    void startImportJob({ db, sandbox }, { jobId: job.id, projectId: project.id, sourceUrl: url, branch })
    sendSuccess(res, { project: formatProject(project), jobId: job.id, status: 'pending' }, { status: 202 })
  })

  return router
}
