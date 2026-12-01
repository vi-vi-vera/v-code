import { gzipSync } from 'node:zlib'

/** 测试用：手写最小 tar.gz（512 字节头 + 按 512 对齐的正文 + 两个零块），返回 base64 */
export function makeTar(entries: { name: string; content: Buffer; type?: string }[]): string {
  const blocks: Buffer[] = []
  for (const entry of entries) {
    const header = Buffer.alloc(512)
    header.write(entry.name, 0, 100, 'utf8')
    header.write(entry.content.length.toString(8).padStart(11, '0'), 124, 12, 'utf8')
    header.write('0000000\0', 148, 8, 'utf8')
    header.write(entry.type ?? '0', 156, 1, 'utf8')
    header.write('ustar\0', 257, 6, 'utf8')
    header.write('00', 263, 2, 'utf8')
    blocks.push(header)
    blocks.push(entry.content)
    const padding = (512 - (entry.content.length % 512)) % 512
    if (padding > 0) blocks.push(Buffer.alloc(padding))
  }
  blocks.push(Buffer.alloc(1024))
  return gzipSync(Buffer.concat(blocks)).toString('base64')
}

export function makeArchive(files: Record<string, string>): string {
  return makeTar(Object.entries(files).map(([name, content]) => ({ name, content: Buffer.from(content) })))
}
