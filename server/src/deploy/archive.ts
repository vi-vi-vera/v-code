import path from 'node:path'
import { gunzipSync } from 'node:zlib'

/**
 * 构建产物的打包/解包。与 11a 的 readArchive 不同：这里必须**原样保留二进制**
 * （图片、字体、wasm），不能按文本解码，所以单独写一个解析器。
 */

const BLOCK = 512
export const MAX_ARCHIVE_BYTES = 20 * 1024 * 1024
export const MAX_FILE_BYTES = 10 * 1024 * 1024
export const MAX_TOTAL_BYTES = 20 * 1024 * 1024
export const MAX_FILES = 2000

export type ArchiveEntry = { path: string; data: Buffer }

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.eot': 'application/vnd.ms-fontobject',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml',
  '.wasm': 'application/wasm',
}

export function mimeFromPath(filePath: string) {
  return MIME[path.extname(filePath).toLowerCase()] ?? 'application/octet-stream'
}

/** tar 里的路径只用于按路径查库，不能跑出产物目录 */
export function safeDeployPath(raw: string): string {
  const name = raw.replace(/^\.\//, '')
  if (!name || name.includes('\0') || name.startsWith('/') || path.posix.isAbsolute(name)) {
    throw new Error(`产物里有不合法的路径：${raw}`)
  }
  if (name.split('/').includes('..')) throw new Error(`产物里有穿越路径：${raw}`)
  const normalized = path.posix.normalize(name)
  if (normalized === '.' || normalized.startsWith('../') || normalized.startsWith('/')) {
    throw new Error(`产物里有不合法的路径：${raw}`)
  }
  return normalized
}

function readString(buf: Buffer, start: number, length: number): string {
  return buf.subarray(start, start + length).toString('utf8').split('\0')[0] ?? ''
}

/**
 * 解开 base64 编码的 tar.gz。支持 ustar prefix 与 GNU longname，
 * 跳过目录和 pax 扩展头；带 gzip 魔数校验与总大小/文件数上限。
 */
export function extractArchive(archive: string): ArchiveEntry[] {
  if (!archive) return []
  const bytes = Buffer.from(archive, 'base64')
  if (bytes.length < 2 || bytes[0] !== 0x1f || bytes[1] !== 0x8b) throw new Error('构建产物不是 gzip 归档')
  if (bytes.length > MAX_ARCHIVE_BYTES) throw new Error('构建产物超过 20MB，请精简后重试')
  const tar = gunzipSync(bytes)
  const entries: ArchiveEntry[] = []
  let offset = 0
  let longName: string | null = null
  let total = 0

  while (offset + BLOCK <= tar.length) {
    const header = tar.subarray(offset, offset + BLOCK)
    if (header.every((byte) => byte === 0)) break

    const rawName = readString(header, 0, 100)
    const prefix = readString(header, 345, 500)
    const size = Number.parseInt(readString(header, 124, 12).trim(), 8) || 0
    const type = String.fromCharCode(header[156] ?? 48)
    const start = offset + BLOCK
    const end = start + size
    if (end > tar.length) throw new Error('构建产物里的 tar 数据不完整')
    const data = tar.subarray(start, end)
    offset = start + Math.ceil(size / BLOCK) * BLOCK

    if (type === 'L') {
      longName = data.toString('utf8').split('\0')[0] ?? ''
      continue
    }
    if (type === 'x' || type === 'g' || type === '5' || rawName.endsWith('/')) {
      longName = null
      continue
    }
    if (type !== '0' && type !== '\0' && type !== '7') {
      longName = null
      continue
    }
    const name = longName ?? (prefix ? `${prefix}/${rawName}` : rawName)
    longName = null
    const filePath = safeDeployPath(name)
    if (data.length > MAX_FILE_BYTES) throw new Error(`单个产物文件超过 10MB：${filePath}`)
    total += data.length
    if (total > MAX_TOTAL_BYTES) throw new Error('构建产物解压后超过 20MB，请精简后重试')
    if (entries.length >= MAX_FILES) throw new Error('构建产物文件数超过 2000，请精简后重试')
    entries.push({ path: filePath, data: Buffer.from(data) })
  }
  return entries
}
