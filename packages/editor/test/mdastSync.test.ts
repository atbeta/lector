import { expect, test } from 'bun:test'
import { blockStats, isWhitespaceGap, parseBlocks } from '@lector/core'
import { createBlockText } from '../src/blockText.ts'
import { mdastForEditedBlock } from '../src/mdastSync.ts'

function fixture(raw: string) {
  const blocks = parseBlocks(raw)
  const originals = new Map(blocks.map(b => [b.id, b.raw]))
  return { text: createBlockText({ blocks, originals }), block: blocks[0]! }
}

test('失焦时原文没变就复用预览树，输入后撤回也不重解析', () => {
  const { text, block } = fixture('原文')
  const initial = block.mdast
  text.finalize(block)
  expect(block.mdast).toBe(initial)
  text.syncInput(block, '改动')
  text.syncInput(block, '原文')
  text.finalize(block)
  expect(block.mdast).toBe(initial)
  expect(block.dirty).toBe(false)
})

test('加字后失焦，再删回磁盘原文时统计立即更新，预览在失焦时更新', () => {
  const { text, block } = fixture('原文')
  text.syncInput(block, '# 原文增补')
  expect(block.dirty).toBe(true)
  expect(block.kind).toBe('paragraph')
  text.finalize(block)
  expect(block.kind).toBe('heading')
  text.syncInput(block, '原文')
  expect(block.dirty).toBe(false)
  expect(blockStats(block).words).toBe(2)
  text.finalize(block)
  expect(block.kind).toBe('paragraph')
})

test('程序写入替换未结算输入后，失焦不能再用旧预览来源覆盖新树', () => {
  const { text, block } = fixture('甲')
  text.syncInput(block, '乙')
  text.write(block, '# 标题')
  const heading = block.mdast
  text.finalize(block)
  expect(block.mdast).toBe(heading)
  text.syncInput(block, '甲')
  text.finalize(block)
  expect(block.kind).toBe('paragraph')
  expect(block.dirty).toBe(false)
})

test('新块复用旧 id 时不会继承旧块待结算的输入', () => {
  const { text, block } = fixture('甲')
  text.syncInput(block, '乙')
  const next = parseBlocks('# 标题')[0]!
  next.id = block.id
  const heading = next.mdast
  text.finalize(next)
  expect(next.mdast).toBe(heading)
  text.syncInput(next, '甲')
  text.finalize(next)
  expect(next.kind).toBe('paragraph')
  expect(next.dirty).toBe(false)
})

test('清空标题后仍可聚焦，段间空白不会变成可编辑段落', () => {
  const blocks = parseBlocks('# 标题\n\n正文')
  const text = createBlockText({ blocks, originals: new Map(blocks.map(b => [b.id, b.raw])) })
  const title = blocks[0]!
  const gap = blocks.find(isWhitespaceGap)!
  text.syncInput(title, '')
  text.finalize(title)
  text.write(gap, '\n\n\n')
  expect(title.kind).toBe('paragraph')
  expect(isWhitespaceGap(gap)).toBe(true)
})

test('details 整段重解析仍是源码降级，内部 markdown 不拆成普通块', () => {
  const text = '<details>\n<summary>标题</summary>\n\n- 甲\n- 乙\n\n</details>'
  const next = mdastForEditedBlock(text)
  expect(next.kind).toBe('html')
  expect(next.mdast).toEqual({ type: 'html', value: text })
})

test('普通段落重解析仍是段落', () => {
  const next = mdastForEditedBlock('第二段。')
  expect(next.kind).toBe('paragraph')
  expect((next.mdast as { type?: string }).type).toBe('paragraph')
})
