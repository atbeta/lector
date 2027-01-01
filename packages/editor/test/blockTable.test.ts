import { expect, test } from 'bun:test'
import { applyEncoding, createSourceDocument, isFocusableBlock, parseBlocks, serialize } from '@lector/core'
import { rebaseBlocks, refreshBlockDirty } from '../src/blockBaseline.ts'
import { createBlockTableLifecycle, openBlockTable, rebuildBlockTable } from '../src/blockTable.ts'
import { createDocumentSession, documentVersion, resetSession } from '../src/documentSession.ts'
import { acceptSave, captureBlockSave } from '../src/saveSnapshot.ts'

function open(raw: string) {
  const session = createDocumentSession()
  const source = createSourceDocument('/test.md', raw, 1)
  resetSession(session, source)
  const focus = openBlockTable(session, parseBlocks(source.text))
  return { session, source, focus }
}

test('空白文件首次打开和整篇重建后都有唯一可编辑段落，不增删字节', () => {
  for (const raw of ['', '\uFEFF', '  ', '\uFEFF\r\n', ' \r\n\t\n']) {
    const { session, source, focus } = open(raw)
    expect(focus).toBe(session.blocks[0]!.id)
    expect(session.blocks.filter(isFocusableBlock)).toHaveLength(1)
    expect(applyEncoding(source, serialize(session.blocks))).toBe(raw)
    rebuildBlockTable(session, '其他正文')
    rebuildBlockTable(session, source.text)
    expect(session.blocks.filter(isFocusableBlock)).toHaveLength(1)
    expect(applyEncoding(source, serialize(session.blocks))).toBe(raw)
    expect(refreshBlockDirty(session)).toBe(false)
  }
})

test('尾段偏移变化仍保留身份与基线，首段的本地编辑不能被重解析洗掉', () => {
  const { session, focus } = open('甲\n\n中\n\n乙')
  expect(focus).toBeNull()
  const first = session.blocks[0]!
  const last = session.blocks.at(-1)!
  first.raw = '甲字'
  first.dirty = true
  const kept = rebuildBlockTable(session, '甲字\n\n中间段\n\n乙')
  expect(kept.has(first.id)).toBe(true)
  expect(kept.has(last.id)).toBe(true)
  expect(session.blocks.at(-1)!.start).toBeGreaterThan(last.start)
  expect(session.blocks.at(-1)!.id).toBe(last.id)
  expect(session.blocks[0]!.dirty).toBe(true)
  expect(session.originals.get(first.id)).toBe('甲')
  expect(session.blocks[0]).not.toBe(first)
})

test('同偏移改字与重复段落不接错历史，多次重建保持 id 唯一', () => {
  const { session } = open('甲\n\n甲\n\n甲')
  const [first, , middle, , last] = session.blocks
  for (const text of ['甲\n\n乙\n\n甲', '甲\n\n丙\n\n甲', '甲\n\n甲', '甲\n\n甲\n\n甲']) {
    const old = new Set(session.blocks.map(b => b.id))
    const kept = rebuildBlockTable(session, text)
    const ids = session.blocks.map(b => b.id)
    expect(new Set(ids).size).toBe(ids.length)
    expect(kept).toEqual(new Set(ids.filter(id => old.has(id))))
    expect(session.originals.size).toBe(ids.length)
    expect(serialize(session.blocks)).toBe(text)
    expect(kept.has(first!.id)).toBe(true)
    expect(kept.has(middle!.id)).toBe(false)
    if (text.includes('乙')) expect(kept.has(last!.id)).toBe(true)
  }
})

test('中段新块与沿用的尾段偏移相撞时，只让尾段继承原 id', () => {
  const { session } = open('甲\n\n乙')
  const tailId = session.blocks.at(-1)!.id
  const kept = rebuildBlockTable(session, '甲\n\n丙\n\n乙')
  expect(kept.has(tailId)).toBe(true)
  expect(session.blocks.at(-1)!.id).toBe(tailId)
  expect(session.blocks[2]!.id).not.toBe(tailId)
  expect(session.originals.get(session.blocks[2]!.id)).toBe('丙')
})

test('整篇回到磁盘原文时，清除继承块上过时的本地基线', () => {
  const { session, source } = open('甲\n\n乙')
  const first = session.blocks[0]!
  session.originals.set(first.id, '旧基线')
  first.dirty = true
  session.structuralDirty = true
  rebuildBlockTable(session, source.text)
  expect(session.originals.get(first.id)).toBe('甲')
  expect(session.blocks.every(b => !b.dirty)).toBe(true)
  expect(refreshBlockDirty(session)).toBe(false)
})

test('写盘途中切档改动同长度正文，迟到回执不能把新内容标净', () => {
  const { session } = open('甲\r\n\r\n乙\n')
  const snapshot = captureBlockSave(session, documentVersion(session))
  session.revision++
  rebuildBlockTable(session, '甲\r\n\r\n丙\n')
  expect(acceptSave(session, snapshot, '/test.md', 2)).toBe(true)
  rebaseBlocks(session, snapshot)
  expect(refreshBlockDirty(session)).toBe(true)
  expect(serialize(session.blocks)).toBe('甲\r\n\r\n丙\n')
  const block = session.blocks.find(b => b.raw === '丙')!
  block.raw = '乙'
  block.dirty = true
  expect(refreshBlockDirty(session)).toBe(false)
  expect(block.dirty).toBe(false)
  expect(session.originals.get(block.id)).toBe('乙')
})

test('源码档保存时旧块表可与快照同版本，退回旧正文仍按新磁盘内容判脏', () => {
  const { session } = open('原文')
  const snapshot = { ...documentVersion(session), text: '新文' }
  expect(acceptSave(session, snapshot, '/test.md', 2)).toBe(true)
  rebaseBlocks(session, snapshot)
  expect(serialize(session.blocks)).toBe('原文')
  expect(refreshBlockDirty(session)).toBe(true)
  rebuildBlockTable(session, '新文')
  expect(refreshBlockDirty(session)).toBe(false)
})

test('只有最后一次绘制可恢复分片，卸载、换表和重置使旧回调失效', async () => {
  const { session } = open('甲\n\n乙')
  const done: (() => void)[] = []
  const events: string[] = []
  const table = createBlockTableLifecycle({
    session,
    renderer: {
      render: async settle => { done.push(settle) },
      detach: () => events.push('detach'),
      forget: id => events.push('forget ' + id),
      reset: () => events.push('reset'),
    },
    parsing: {
      pause: () => events.push('pause'),
      resume: () => events.push('resume'),
      reset: () => events.push('cancel'),
    },
  })
  await table.render()
  await table.render()
  done.shift()!()
  expect(events.splice(0)).toEqual(['pause', 'pause'])
  done.shift()!()
  expect(events.splice(0)).toEqual(['resume'])
  const [head, gap, tail] = session.blocks
  await table.render()
  table.detach()
  await table.render()
  const retained = table.replace('增补\n\n乙')
  await table.render()
  table.reset()
  for (const stale of done) stale()
  expect(retained).toEqual(new Set([gap!.id, tail!.id]))
  expect(events).toEqual(['pause', 'pause', 'detach', 'pause', 'cancel', 'forget ' + head!.id,
    'pause', 'cancel', 'reset'])
})
