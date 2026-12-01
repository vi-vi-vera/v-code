import { createHash } from 'node:crypto'
import path from 'node:path'
import { gunzipSync } from 'node:zlib'
import { diffLines } from 'diff'
import { MAX_TEXT_BYTES } from '../workspace/paths.js'

/**
 * 版本差异的纯计算：把两份 tar.gz 存档解开，逐文件比较。
 *
 * 对应源码 version.service.ts 的 buildContentDiffResult / getVersionDiff，
 * 但只做「相邻两版」这一个场景，不接 git checkpoint、对象存储与懒迁移。
 * 这里不访问数据库和沙箱，方便单测覆盖各种边界。
 */

const BLOCK = 512

export type ChangeType = 'added' | 'modified' | 'deleted'

export type ArchiveFile = {
  /** 文本正文；二进制或超大文件为空串 */
  content: string
  size: number
  isBinary: boolean
  tooLarge: boolean
  /** 内容摘要，用来判断文件是否真的变了（正文可能被跳过） */
  digest: string
}

export type FileChange = {
  path: string
  changeType: ChangeType
  oldSize: number
  newSize: number
  linesAdded: number
  linesDeleted: number
  isBinary: boolean
  tooLarge: boolean
  /** 二进制 / 超大文件为 null，接口据此只展示统计不给正文 */
  oldContent: string | null
  newContent: string | null
}

export type DiffStats = { filesChanged: number; insertions: number; deletions: number }
export type DiffResult = { changes: FileChange[]; stats: DiffStats }

/** tar 里的路径只用于展示和拼接，不能跑出工作区，也不接受绝对路径 */
function archivePath(raw: string): string {
  const name = raw.replace(/^\.\//, '')
  if (!name || name.includes('\0') || name.startsWith('/') || path.posix.isAbsolute(name)) {
    throw new Error(`存档里有不合法的文件路径：${raw}`)
  }
  if (name.split('/').includes('..')) throw new Error(`存档里有穿越路径：${raw}`)
  const normalized = path.posix.normalize(name)
  if (normalized === '.' || normalized.startsWith('../') || normalized.startsWith('/')) {
    throw new Error(`存档里有不合法的文件路径：${raw}`)
  }
  return normalized
}

function readString(buf: Buffer, start: number, length: number): string {
  return buf.subarray(start, start + length).toString('utf8').split('\0')[0] ?? ''
}

function countLines(text: string): number {
  if (!text) return 0
  return text.split('\n').length - (text.endsWith('\n') ? 1 : 0)
}

function describe(data: Buffer): ArchiveFile {
  const text = data.toString('utf8')
  const isBinary = data.includes(0) || text.includes('\uFFFD')
  const tooLarge = data.length > MAX_TEXT_BYTES
  return {
    content: isBinary || tooLarge ? '' : text,
    size: data.length,
    isBinary,
    tooLarge,
    digest: createHash('sha256').update(data).digest('hex'),
  }
}

/**
 * 解开 base64 编码的 tar.gz。用 Node 内置 zlib + 手写 tar 头解析，
 * 支持 ustar prefix 与 GNU longname，忽略目录和 pax 扩展头。
 */
export function readArchive(archive: string): Map<string, ArchiveFile> {
  if (!archive) return new Map()
  const bytes = Buffer.from(archive, 'base64')
  if (bytes.length < 2 || bytes[0] !== 0x1f || bytes[1] !== 0x8b) throw new Error('存档不是 gzip 归档')
  const tar = gunzipSync(bytes)
  const files = new Map<string, ArchiveFile>()
  let offset = 0
  let longName: string | null = null

  while (offset + BLOCK <= tar.length) {
    const header = tar.subarray(offset, offset + BLOCK)
    if (header.every((byte) => byte === 0)) break

    const rawName = readString(header, 0, 100)
    const prefix = readString(header, 345, 500)
    const size = Number.parseInt(readString(header, 124, 12).trim(), 8) || 0
    const type = String.fromCharCode(header[156] ?? 48)
    const start = offset + BLOCK
    const end = start + size
    if (end > tar.length) throw new Error('存档里的 tar 数据不完整')
    const data = tar.subarray(start, end)
    offset = start + Math.ceil(size / BLOCK) * BLOCK

    // GNU longname 的内容是下一个条目的真实路径；pax 头只带元数据，跳过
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
    files.set(archivePath(name), describe(data))
  }
  return files
}

/** 逐路径比较两份文件表：内容相同跳过，缺 old 是新增，缺 new 是删除，否则修改 */
export function compareFiles(oldFiles: Map<string, ArchiveFile>, newFiles: Map<string, ArchiveFile>): DiffResult {
  const paths = [...new Set([...oldFiles.keys(), ...newFiles.keys()])].sort()
  const changes: FileChange[] = []

  for (const filePath of paths) {
    const oldFile = oldFiles.get(filePath)
    const newFile = newFiles.get(filePath)
    if (oldFile && newFile && oldFile.digest === newFile.digest) continue

    const changeType: ChangeType = !oldFile ? 'added' : !newFile ? 'deleted' : 'modified'
    const isBinary = !!oldFile?.isBinary || !!newFile?.isBinary
    const tooLarge = !!oldFile?.tooLarge || !!newFile?.tooLarge
    const inline = !isBinary && !tooLarge
    const oldContent = inline ? (oldFile?.content ?? '') : null
    const newContent = inline ? (newFile?.content ?? '') : null
    let linesAdded = 0
    let linesDeleted = 0

    if (inline) {
      if (changeType === 'added') linesAdded = countLines(newContent!)
      else if (changeType === 'deleted') linesDeleted = countLines(oldContent!)
      else {
        for (const part of diffLines(oldContent!, newContent!)) {
          if (part.added) linesAdded += countLines(part.value)
          else if (part.removed) linesDeleted += countLines(part.value)
        }
      }
    }

    changes.push({
      path: filePath,
      changeType,
      oldSize: oldFile?.size ?? 0,
      newSize: newFile?.size ?? 0,
      linesAdded,
      linesDeleted,
      isBinary,
      tooLarge,
      oldContent,
      newContent,
    })
  }

  return {
    changes,
    stats: {
      filesChanged: changes.length,
      insertions: changes.reduce((sum, change) => sum + change.linesAdded, 0),
      deletions: changes.reduce((sum, change) => sum + change.linesDeleted, 0),
    },
  }
}

/** 从两份存档直接算差异；parentArchive 为 null 表示首版（所有文件都是新增） */
export function compareArchives(parentArchive: string | null, archive: string): DiffResult {
  return compareFiles(parentArchive ? readArchive(parentArchive) : new Map(), readArchive(archive))
}
