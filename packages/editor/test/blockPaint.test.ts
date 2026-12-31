import { expect, test } from 'bun:test'
import { parseBlocks } from '@lector/core'
import { blockPaintSurface, sameBlockPaint, createBlockPaintCache, type BlockPaint } from '../src/blockPaint.ts'

const settings = { markHighlight: true, math: true, emojiShortcodes: true, mermaid: 'light' }

const snap = (over: Partial<BlockPaint> = {}): BlockPaint => ({
  raw: '- [ ] 任务\n',
  kind: 'list',
  surface: 'preview',
  settings,
  ...over,
})

test('原文与绘制条件都没变就跳过重绘', () => {
  expect(sameBlockPaint(snap(), snap())).toBe(true)
})

test('改 raw / 表面 / kind 都要重绘', () => {
  const prev = snap()
  expect(sameBlockPaint(prev, snap({ raw: '- [x] 任务\n' }))).toBe(false)
  expect(sameBlockPaint(prev, snap({ surface: 'cm' }))).toBe(false)
  expect(sameBlockPaint(prev, snap({ kind: 'paragraph' }))).toBe(false)
})

test('阅读档与编辑档的未聚焦预览是同一种表面', () => {
  expect(blockPaintSurface(false)).toBe('preview')
  expect(blockPaintSurface(true)).toBe('cm')
})

test('从没画过（prev 空）必须画', () => {
  expect(sameBlockPaint(undefined, snap())).toBe(false)
})

test('高亮、行内标签、短代码与公式分别响应对应的开关', () => {
  for (const [key, raw] of [
    ['markHighlight', '==高亮=='],
    ['markHighlight', '<MARK>高亮</MARK>'],
    ['emojiShortcodes', ':smile:'],
    ['emojiShortcodes', '&#58;smile&#58;'],
    ['math', '$x^2$'],
  ] as const) {
    const off = { ...settings, [key]: false }
    expect(sameBlockPaint(snap({ raw }), snap({ raw, settings: off }))).toBe(false)
    expect(sameBlockPaint(snap({ raw, settings: off }), snap({ raw }))).toBe(false)
    expect(sameBlockPaint(snap(), snap({ settings: off }))).toBe(true)
  }
})

test('设置变化让预览失效，不碰聚焦编辑器，失焦后重画', () => {
  const block = parseBlocks('==mark==')[0]!
  let focused: string | null = null
  const cache = createBlockPaintCache(() => focused, settings)
  cache.remember(block)
  cache.configure({ ...settings, markHighlight: false })
  expect(cache.isCurrent(block)).toBe(false)
  focused = block.id
  cache.remember(block)
  cache.configure(settings)
  expect(cache.isCurrent(block)).toBe(true)
  focused = null
  expect(cache.isCurrent(block)).toBe(false)
  cache.remember(block)
  expect(cache.isCurrent(block)).toBe(true)
  cache.clear()
  expect(cache.has(block.id)).toBe(false)
})

test('纸面变化只刷新图表，解析中占位不读正文', () => {
  const dark = { ...settings, mermaid: 'dark', math: false }
  for (const [kind, raw, expected] of [
    ['code', '~~~Mermaid\nflowchart LR\n~~~', false],
    ['code', '~~~ts\nconst a = 1\n~~~', true],
    ['paragraph', 'mermaid', true],
    ['pending', '==mark== $a$', true],
  ] as const) {
    expect(sameBlockPaint(snap({ kind, raw }), snap({ kind, raw, settings: dark }))).toBe(expected)
  }
})

test('相同内容再次绘制、删除或清空后，旧的异步补画凭据失效', () => {
  const block = parseBlocks('$x$')[0]!
  const cache = createBlockPaintCache(() => null, settings)
  const first = cache.remember(block)
  expect(cache.owns(block.id, first)).toBe(true)
  const second = cache.remember(block)
  expect(cache.owns(block.id, first)).toBe(false)
  expect(cache.owns(block.id, second)).toBe(true)
  cache.delete(block.id)
  expect(cache.owns(block.id, second)).toBe(false)
  const third = cache.remember(block)
  cache.clear()
  expect(cache.owns(block.id, third)).toBe(false)
})
