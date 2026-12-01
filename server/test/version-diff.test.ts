import { describe, expect, it } from 'vitest'
import { compareArchives, compareFiles, readArchive } from '../src/version/diff.js'
import { MAX_TEXT_BYTES } from '../src/workspace/paths.js'
import { makeArchive as archive, makeTar as tar } from './tar.js'

describe('解开版本存档', () => {
  it('解析普通文件并去掉 ./ 前缀', () => {
    const files = readArchive(archive({ './a.txt': 'hello', 'src/b.ts': 'world' }))
    expect([...files.keys()]).toEqual(['a.txt', 'src/b.ts'])
    expect(files.get('a.txt')).toMatchObject({ content: 'hello', size: 5, isBinary: false, tooLarge: false })
  })

  it('空存档等价于空文件表', () => {
    expect(readArchive('').size).toBe(0)
  })

  it('拒绝路径穿越与绝对路径', () => {
    expect(() => readArchive(archive({ '../evil.txt': 'x' }))).toThrow('穿越路径')
    expect(() => readArchive(archive({ '/etc/passwd': 'x' }))).toThrow('不合法的文件路径')
  })

  it('非 gzip 内容直接报错', () => {
    expect(() => readArchive(Buffer.from('not gzip').toString('base64'))).toThrow('不是 gzip 归档')
  })

  it('二进制文件不保留正文', () => {
    const files = readArchive(tar([{ name: 'img.bin', content: Buffer.from([0, 1, 2, 0]) }]))
    expect(files.get('img.bin')).toMatchObject({ isBinary: true, content: '', size: 4 })
  })

  it('超过 1MB 的文件标记 tooLarge 且不保留正文', () => {
    const big = Buffer.alloc(MAX_TEXT_BYTES + 1, 0x61)
    const files = readArchive(tar([{ name: 'big.txt', content: big }]))
    expect(files.get('big.txt')).toMatchObject({ tooLarge: true, content: '', size: big.length })
  })

  it('支持 GNU longname 与 pax 扩展头', () => {
    const long = `deep/${'x'.repeat(120)}/file.txt`
    const files = readArchive(
      tar([
        { name: './PaxHeaders/0/file', content: Buffer.from('30 mtime=1\n'), type: 'x' },
        { name: '././@LongLink', content: Buffer.from(`${long}\0`), type: 'L' },
        { name: 'placeholder', content: Buffer.from('ok') },
      ]),
    )
    expect([...files.keys()]).toEqual([long])
  })
})

describe('比较两个版本', () => {
  const before = archive({ 'same.txt': 'unchanged\n', 'gone.txt': 'a\nb\n', 'edit.txt': 'one\ntwo\n' })
  const after = archive({ 'same.txt': 'unchanged\n', 'edit.txt': 'one\nTWO\n', 'new.txt': 'x\n' })

  it('只列出真正变化的文件，并统计增删行数', () => {
    const result = compareArchives(before, after)
    expect(result.changes.map((c) => [c.path, c.changeType])).toEqual([
      ['edit.txt', 'modified'],
      ['gone.txt', 'deleted'],
      ['new.txt', 'added'],
    ])
    expect(result.stats).toEqual({ filesChanged: 3, insertions: 2, deletions: 3 })
    const edited = result.changes[0]!
    expect(edited.oldContent).toBe('one\ntwo\n')
    expect(edited.newContent).toBe('one\nTWO\n')
    expect(edited.linesAdded).toBe(1)
    expect(edited.linesDeleted).toBe(1)
  })

  it('首版没有 parent：所有文件都是新增', () => {
    const result = compareArchives(null, archive({ 'a.txt': 'a\n', 'b.txt': 'b\n' }))
    expect(result.changes.map((c) => c.changeType)).toEqual(['added', 'added'])
    expect(result.stats).toEqual({ filesChanged: 2, insertions: 2, deletions: 0 })
  })

  it('两份内容完全相同时没有变更', () => {
    expect(compareArchives(before, before).stats).toEqual({ filesChanged: 0, insertions: 0, deletions: 0 })
  })

  it('二进制 / 超大文件只给统计，不给正文，也不强行算行差异', () => {
    const parent = tar([{ name: 'img.bin', content: Buffer.from([0, 1]) }])
    const next = tar([{ name: 'img.bin', content: Buffer.from([0, 2]) }])
    const [change] = compareArchives(parent, next).changes
    expect(change).toMatchObject({ changeType: 'modified', isBinary: true, oldContent: null, newContent: null, linesAdded: 0 })
  })

  it('compareFiles 可以只比较内存里的文件表', () => {
    const result = compareFiles(new Map(), readArchive(archive({ 'x.txt': 'x' })))
    expect(result.changes[0]!.changeType).toBe('added')
  })
})
