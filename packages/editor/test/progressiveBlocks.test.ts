import { describe, expect, test } from 'bun:test'
import { createChunkedParser, parseBlocks, serialize, type ChunkStepResult } from '@lector/core'
import { createDocumentSession } from '../src/documentSession.ts'
import { advanceBlocks, coveredEndBeforePending } from '../src/progressiveBlocks.ts'

describe('渐进解析的覆盖终点', () => {
  test('文末插入的 end 为 0 的块不会把覆盖区间拉回文首', () => {
    expect(
      coveredEndBeforePending([
        { kind: 'paragraph', end: 100 },
        { kind: 'pending', end: 5000 },
        { kind: 'paragraph', end: 0 },
      ]),
    ).toBe(100)
  })

  test('占位块前面后插入的块不参与，已解析块的最大 end 才算', () => {
    expect(
      coveredEndBeforePending([
        { kind: 'paragraph', end: 40 },
        { kind: 'paragraph', end: 0 },
        { kind: 'paragraph', end: 80 },
        { kind: 'pending', end: 5000 },
      ]),
    ).toBe(80)
  })
})

function scripted(text: string, steps: ChunkStepResult[]) {
  return {
    ...createChunkedParser(text),
    get done() { return steps.length === 0 },
    step: () => steps.shift()!,
  }
}

test('同批追加、接缝撤回和补桩只交付最终块，占位之后的用户段落留在文末', () => {
  const session = createDocumentSession()
  const pending = { ...parseBlocks('abcdef')[0]!, kind: 'pending' as const, id: 'pending' }
  const inserted = { ...parseBlocks('末段')[0]!, id: 'insert', end: 0 }
  session.blocks = [pending, inserted]
  const final = parseBlocks('abc')[0]!
  const parser = scripted('abcdef', [
    { append: parseBlocks('a'), retract: 0, replacements: [], done: false },
    { append: parseBlocks('abc'), retract: 1, replacements: [], done: false },
    { append: [], retract: 0, replacements: [{ start: 0, end: 3, blocks: [final] }], done: true },
  ])
  const { fresh, dropped } = advanceBlocks(session, parser, () => true)
  expect(fresh).toHaveLength(1)
  expect(fresh[0]).toBe(final)
  expect(dropped.size).toBe(0)
  expect(session.blocks).toEqual([final, pending, inserted])
  expect(pending.raw).toBe('def')
  expect(session.originals.get(pending.id)).toBe('def')
  expect(session.originals.has('b0:1')).toBe(false)
  expect(serialize(session.blocks)).toBe('abcdef末段')
})

test('引用替换按整个原片交接，聚焦、脏块或已经存盘的改动保护同片其他块', () => {
  const text = '甲\n\n乙'
  for (const state of ['focused', 'dirty', 'saved', 'clean']) {
    const session = createDocumentSession()
    session.blocks = parseBlocks(text)
    const first = session.blocks[0]!
    const last = session.blocks.at(-1)!
    if (state === 'focused') session.focusedId = last.id
    if (state === 'dirty') last.dirty = true
    if (state === 'saved') last.raw = '改过'
    session.originals = new Map(session.blocks.map(b => [b.id, b.raw]))
    const blocks = parseBlocks(text)
    const parser = scripted(text, [{
      append: [], retract: 0, replacements: [{ start: 0, end: text.length, blocks }], done: true,
    }])
    const { fresh, dropped } = advanceBlocks(session, parser, () => true)
    if (state === 'clean') {
      expect(fresh).toEqual(blocks)
      expect(session.blocks[0]).toBe(blocks[0])
      expect([...dropped]).toEqual(blocks.map(b => b.id))
    } else {
      expect(session.blocks[0]).toBe(first)
      expect(session.blocks.at(-1)).toBe(last)
      expect(fresh).toHaveLength(0)
      expect(dropped.size).toBe(0)
    }
    expect(session.originals.get(last.id)).toBe(last.raw)
  }
})
