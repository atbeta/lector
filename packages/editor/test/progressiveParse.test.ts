import { expect, test } from 'bun:test'
import { serialize } from '@lector/core'
import { createDocumentSession } from '../src/documentSession.ts'
import { createProgressiveParse } from '../src/progressiveParse.ts'

const raw = ('## 标题\n\n' + '正文'.repeat(250) + '\n\n').repeat(250) + '最后一段'

function fixture() {
  const session = createDocumentSession()
  const queue = new Set<() => void>()
  const events: string[] = []
  const parse = createProgressiveParse({
    session,
    schedule(run) {
      queue.add(run)
      return () => queue.delete(run)
    },
    yieldDelay: () => 16,
    onDrop() {},
    onBatch: () => events.push('batch'),
    onStatus() {},
    onOutline() {},
    onComplete: (paint) => events.push(paint ? 'paint' : 'flush'),
  })
  function open(text: string) {
    const opened = parse.beginOpen(text)
    session.blocks = opened.blocks
    session.originals = new Map(session.blocks.map(b => [b.id, b.raw]))
    if (opened.parser) parse.start(opened.parser)
  }
  function drain() {
    for (const run of queue) {
      queue.delete(run)
      run()
    }
  }
  return { session, queue, events, parse, open, drain }
}

test('首屏投影只统计已覆盖的块，排除尾部占位', () => {
  const { parse } = fixture()
  const short = parse.beginOpen('短文档')
  expect(short.headBlocks).toBe(short.blocks.length)
  const head = parse.beginOpen(raw)
  expect(head.blocks.at(-1)?.kind).toBe('pending')
  expect(head.headBlocks).toBe(head.blocks.length - 1)
  expect(head.covered).toBe(head.blocks[head.headBlocks - 1]!.end)
})

test('短文档不调度，长文档暂停时保留原文且没有轮询，恢复只排一份任务', () => {
  const { session, queue, events, parse, open, drain } = fixture()
  open('短文档')
  expect(queue.size).toBe(0)
  parse.pause()
  open(raw)
  expect(session.blocks.at(-1)?.kind).toBe('pending')
  expect(serialize(session.blocks)).toBe(raw)
  expect(queue.size).toBe(0)
  parse.resume()
  parse.resume()
  expect(queue.size).toBe(1)
  const [stale] = queue
  parse.pause()
  expect(queue.size).toBe(0)
  parse.resume()
  stale!()
  expect(events).toEqual([])
  expect(queue.size).toBe(1)
  drain()
  expect(events.at(-1)).toBe('paint')
  expect(session.blocks.some(b => b.kind === 'pending')).toBe(false)
  expect(serialize(session.blocks)).toBe(raw)
  expect(session.originals.has('pending')).toBe(false)
  expect(session.blocks.every(b => session.originals.get(b.id) === b.raw)).toBe(true)
})

test('换文档后迟到的旧任务不能追加旧块或取消新任务', () => {
  const { session, queue, events, parse, open, drain } = fixture()
  open(raw)
  const [stale] = queue
  parse.reset()
  expect(queue.size).toBe(0)
  open(raw + '新文档')
  stale!()
  expect(events).toEqual([])
  expect(queue.size).toBe(1)
  drain()
  expect(serialize(session.blocks)).toBe(raw + '新文档')
  expect(events.filter(e => e === 'paint')).toHaveLength(1)
})

test('结构编辑同步排空时保留首屏改动，不重复绘制或结算', () => {
  const { session, queue, events, parse, open } = fixture()
  open(raw)
  const [stale] = queue
  const first = session.blocks[0]!
  first.raw = '## 已编辑'
  first.dirty = true
  parse.flush()
  stale!()
  parse.flush()
  expect(queue.size).toBe(0)
  expect(events).toEqual(['flush'])
  expect(serialize(session.blocks)).toBe(raw.replace('## 标题', '## 已编辑'))
  expect(session.blocks[0]).toBe(first)
})
