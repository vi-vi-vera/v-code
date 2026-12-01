import path from 'node:path'
import { Router } from 'express'
import type { Db } from '../db/client.js'
import { safeDeployPath } from '../deploy/archive.js'
import { activeDeployment, deploymentEntry, findDeploymentFile } from '../deploy/service.js'

/**
 * 已发布站点的静态文件服务（对应源码 deploy-static.controller.ts 的精简版）。
 *
 * 与 /preview 不同：这里**不挂会话鉴权**，站点是发布给别人看的。
 * 路径 /deploy/{hash}/... 由 nginx / Vite 原样转发到后端，前缀在这里去掉。
 */

function requestPath(rawUrl: string): string {
  let pathname: string
  try {
    pathname = decodeURIComponent(new URL(rawUrl, 'http://localhost').pathname)
  } catch {
    return 'index.html'
  }
  const relative = pathname.replace(/^\/+/, '')
  if (!relative) return 'index.html'
  try {
    return safeDeployPath(relative)
  } catch {
    throw new Error('路径不合法')
  }
}

/** 先改写页面里的绝对路径，再注入 <base>；顺序反了会把注入的 base 自己改写一次 */
function rewriteHtml(html: string, base: string) {
  // Vite 用了 --base 时资源路径已经带前缀，跳过它们，避免拼成 /deploy/x/deploy/x/...
  const alreadyPrefixed = base.slice(1)
  return html
    .replace(/(src|href)=(["'])\/(?!\/)([^"']*)\2/g, (match, attr: string, quote: string, rest: string) =>
      rest.startsWith(alreadyPrefixed) ? match : `${attr}=${quote}${base}${rest}${quote}`,
    )
    .replace(/<head([^>]*)>/i, `<head$1><base href="${base}">`)
}

export function createDeployStaticRouter(db: Db) {
  const router = Router()

  router.use('/:hash', async (req, res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.status(405).send('只支持 GET / HEAD')
      return
    }
    const deployment = await activeDeployment(db, req.params.hash)
    if (!deployment) {
      res.status(404).send('站点还没有发布，或已经下线')
      return
    }
    const base = path.posix.join('/deploy', req.params.hash, '/')

    let filePath: string
    try {
      filePath = requestPath(req.url)
    } catch {
      res.status(400).send('路径不合法')
      return
    }

    let file = await findDeploymentFile(db, deployment.id, filePath)
    // SPA fallback：浏览器导航（非静态资源）找不到时回 index.html
    const wantsHtml = (req.headers.accept ?? '').includes('text/html')
    if (!file && wantsHtml) file = await deploymentEntry(db, deployment.id)
    if (!file) {
      res.status(404).send('Not found')
      return
    }

    let body = Buffer.from(file.content, 'base64')
    if (file.mime.startsWith('text/html')) body = Buffer.from(rewriteHtml(body.toString('utf8'), base))
    res.writeHead(200, {
      'content-type': file.mime,
      'content-length': body.length,
      'cache-control': 'no-cache',
    })
    if (req.method === 'HEAD') res.end()
    else res.end(body)
  })

  return router
}
