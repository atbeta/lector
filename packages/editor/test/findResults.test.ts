import { expect, test } from 'bun:test'
import type { EditorView } from '@codemirror/view'
import { parseBlocks } from '@lector/core'
import type { BlockFindHost, SourceFindHost } from '../src/documentSurface.ts'
import { createWholeDocumentSurface } from '../src/wholeDocumentSurface.ts'
import { DEFAULT_FIND_OPTIONS as options, MAX_MATCHES } from '../src/findMatch.ts'
import { blockOccurrence, findCursor } from '../src/findNavigation.ts'
import { planFindReplacement, replaceAllMatches } from '../src/findReplace.ts'
import { collectFindResults } from '../src/findResults.ts'

function blocksFixture() {
  const blocks = parseBlocks('one ONE\n\nzero\n\none\n\none')
  const writes: string[] = []
  const host: BlockFindHost = {
    kind: 'blocks',
    getBlocks: () => blocks,
    scrollTo() {},
    replaceAll: (from, to) => { writes.push(from + to) },
  }
  return { blocks, host, writes }
}

test('分块命中顺序保留块内序号，不计无命中块和未解析的尾部', () => {
  const { blocks, host } = blocksFixture()
  blocks.at(-1)!.kind = 'pending'
  const results = collectFindResults(host, 'one', options)
  expect(results.pending).toBe(true)
  expect(results.total).toBe(3)
  expect([...results.blocks.values()]).toEqual([2, 1])
  expect(blockOccurrence(results, 0)).toEqual({ id: blocks[0]!.id, nth: 0 })
  expect(blockOccurrence(results, 1)).toEqual({ id: blocks[0]!.id, nth: 1 })
  expect(blockOccurrence(results, 2)).toEqual({ id: blocks.find(b => b.raw === 'one')!.id, nth: 0 })
  expect(blockOccurrence(results, 3)).toBeNull()
  expect(blockOccurrence(results, -1)).toBeNull()
  expect(collectFindResults(host, 'one', { ...options, caseSensitive: true }).total).toBe(2)
})

test('逐处首尾循环，刷新保留有效位置，命中减少或清空后安全归零', () => {
  expect(findCursor(2, 3, 1)).toBe(0)
  expect(findCursor(0, 3, -1)).toBe(2)
  expect(findCursor(1, 3, 0)).toBe(1)
  expect(findCursor(2, 2, 0)).toBe(0)
  expect(findCursor(2, 0, -1)).toBe(0)
  expect(findCursor(0, 1, -1)).toBe(0)
})

test('整篇无效模式不取正文，字面量按行扫描并在达到上限时停止', () => {
  let reads = 0
  const host: SourceFindHost = {
    kind: 'source',
    getDoc: () => ({
      lines: 3,
      line(n) {
        reads++
        if (n === 3) throw new Error('超过命中上限仍在扫描')
        return n === 1 ? { from: 0, text: 'a' } : { from: 2, text: 'a'.repeat(MAX_MATCHES) }
      },
    }),
    reveal() {},
    clear() {},
  }
  for (const [query, error] of [['', 'empty'], ['[', 'invalid-regex'], ['(a+)+', 'risky-regex']] as const) {
    const results = collectFindResults(host, query, { ...options, regex: true })
    expect(results.pattern).toEqual({ ok: false, error })
    expect(results.total).toBe(0)
  }
  expect(reads).toBe(0)
  const results = collectFindResults(host, 'a', options)
  expect(results.total).toBe(MAX_MATCHES)
  expect(results.hits[1]).toEqual({ start: 2, end: 3 })
  expect(reads).toBe(2)
  expect(replaceAllMatches(host, 'a', 'b', options)).toBe('unavailable')
})

test('点击时重新检查未解析尾部，替换计划只收录实际变化且不提前写入', () => {
  const { blocks, host, writes } = blocksFixture()
  expect(collectFindResults(host, 'one', options).pending).toBe(false)
  const tail = blocks.at(-1)!
  tail.kind = 'pending'
  expect(replaceAllMatches(host, 'one', 'ONE', options)).toBe('pending')
  expect(planFindReplacement(blocks, 'one', 'ONE', options).size).toBe(0)
  expect(writes).toEqual([])
  tail.kind = 'paragraph'
  const changes = planFindReplacement(blocks, 'one', '$&', options)
  expect([...changes.values()]).toEqual(['$& $&', '$&', '$&'])
  expect(blocks[0]!.raw).toBe('one ONE')
  expect(replaceAllMatches(host, 'one', 'ONE', options)).toBe('done')
  expect(writes).toEqual(['oneONE'])
})

test('旧整篇查找目标不能高亮或清除下一次挂载的视图', () => {
  let view = {} as EditorView
  const calls: string[] = []
  const surface = createWholeDocumentSurface({
    kind: 'source', view: () => view, text: () => '', saveText: () => '', isDirty: () => false,
    markSaved() {}, restoreWhole: () => false,
    revealFind: (_, index, scroll) => calls.push([index, scroll].join('/')),
    clearFind: () => calls.push('clear'),
  })
  const old = surface.findTarget()
  if (old?.kind !== 'source') throw new Error('缺少整篇查找目标')
  const hits = [{ start: 0, end: 1 }]
  old.reveal(hits, 0, false)
  old.clear()
  view = {} as EditorView
  old.reveal(hits, 0, true)
  old.clear()
  expect(calls).toEqual(['0/false', 'clear'])
})
