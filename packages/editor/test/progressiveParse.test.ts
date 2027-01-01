import { expect, test } from 'bun:test'
import { createChunkedParser, serialize, type BlockView, type ChunkStepResult } from '@lector/core'
import { createDocumentSession } from '../src/documentSession.ts'
import { createProgressiveParse } from '../src/progressiveParse.ts'

const raw = ('## 标题\n\n' + '正文'.repeat(250) + '\n\n').repeat(250) + '最后一段'

type Host = Parameters<typeof createProgressiveParse>[0]

function fixture(overrides: Partial<Host> = {}) {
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
    ...overrides,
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

/** 手动推进任务和时钟，每次只走一个解析步骤，不依赖机器负载。 */
function scheduled(steps: ChunkStepResult[]) {
  let time = 1000
  const calls: string[] = []
  const tasks: (() => void)[] = []
  const host = fixture({
    now: () => time,
    // 调度器允许复用取消函数，也可能在取消后仍投递回调。
    schedule(run, delay) {
      tasks.push(run)
      calls.push('delay ' + delay)
      return cancel
    },
    onBatch: blocks => calls.push('batch ' + blocks.map(b => b.raw).join('')),
    onStatus: () => calls.push('status'),
    onOutline: () => calls.push('outline'),
    onComplete: paint => calls.push(paint ? 'paint' : 'flush'),
  })
  function cancel() {}
  const base = createChunkedParser('abc')
  host.parse.start({
    ...base,
    get done() { return steps.length === 0 },
    step() {
      time += 12
      const step = steps.shift()
      if (!step) throw Error('重复推进已结束的任务')
      return step
    },
  })
  return { ...host, tasks, calls, advance: (ms: number) => { time += ms } }
}

function step(raw: string, start: number, done = false): ChunkStepResult {
  const end = start + raw.length
  const block: BlockView = { id: 'b' + start, kind: 'paragraph', start, end, raw, dirty: false, mdast: null }
  return { append: [block], retract: 0, replacements: [], done }
}

test('复用取消函数时，暂停前的回调不能消费恢复后的同一个解析器', () => {
  const { tasks, parse, calls } = scheduled([step('abc', 0, true)])
  parse.pause()
  parse.resume()
  tasks.shift()!()
  expect(calls).toEqual(['delay 0', 'delay 0'])
  tasks.shift()!()
  expect(calls.at(-1)).toBe('paint')
  expect(tasks).toHaveLength(0)
})

test('单片有预算，后续任务按滚动延迟让出，状态与大纲各自节流', () => {
  const { tasks, calls, advance } = scheduled([step('a', 0), step('b', 1), step('c', 2, true)])
  tasks.shift()!()
  expect(calls.splice(0)).toEqual(['delay 0', 'batch a', 'status', 'outline', 'delay 16'])
  advance(200)
  tasks.shift()!()
  expect(calls.splice(0)).toEqual(['batch b', 'status', 'delay 16'])
  advance(300)
  tasks.shift()!()
  expect(calls).toEqual(['batch c', 'status', 'outline', 'paint'])
  expect(tasks).toHaveLength(0)
})

test('末批通知里暂停，恢复后只收尾一次，不重复解析或绘制末批', () => {
  const { parse, queue, drain, events, session } = fixture({
    onBatch() {
      events.push('batch')
      parse.pause()
    },
  })
  parse.start(createChunkedParser('abc'))
  drain()
  expect(events).toEqual(['batch'])
  expect(queue.size).toBe(0)
  parse.resume()
  drain()
  expect(events).toEqual(['batch', 'paint'])
  expect(serialize(session.blocks)).toBe('abc')
})

test('收尾合并 details 后移除旧基线，保留已改写并保存过的首屏块', () => {
  const { open, session, parse } = fixture()
  const prefix = '<details>\n\n内容\n\n</details>\n\n    ## 附录\n\n'
  open(prefix + raw)
  const code = session.blocks.find(b => b.kind === 'code')!
  code.raw += '改'
  session.originals.set(code.id, code.raw)
  parse.flush()
  expect(session.blocks[0]!.raw).toBe('<details>\n\n内容\n\n</details>')
  expect(session.blocks.includes(code)).toBe(true)
  expect(serialize(session.blocks)).toBe(prefix.replace('附录', '附录改') + raw)
  expect(session.originals.size).toBe(session.blocks.length)
  expect(session.blocks.every(b => session.originals.get(b.id) === b.raw)).toBe(true)
})

test('移除占位时重开文档，旧任务不再通知完成，也不清除新任务', () => {
  const next = '新文档\n\n' + raw
  let reopened = false
  const { open, parse, session, events, queue, drain } = fixture({
    onDrop(id) {
      if (id !== 'pending' || reopened) return
      reopened = true
      parse.reset()
      open(next)
    },
  })
  open(raw)
  parse.flush()
  expect(events).toEqual([])
  expect(queue.size).toBe(1)
  drain()
  expect(events.filter(e => e === 'paint')).toHaveLength(1)
  expect(serialize(session.blocks)).toBe(next)
})

test('状态通知内排空剩余分片，不再通知大纲或发起下一轮异步收尾', () => {
  let time = 1000
  const { open, parse, session, events, drain } = fixture({
    now: () => time += 12,
    onStatus() {
      expect(session.blocks.at(-1)?.kind).toBe('pending')
      events.push('status')
      parse.flush()
    },
    onOutline: () => events.push('outline'),
  })
  open(raw)
  drain()
  expect(events).toEqual(['batch', 'status', 'flush'])
  expect(serialize(session.blocks)).toBe(raw)
})

test('同步排空补齐文首引用时，同 id 新块仍有磁盘基线', () => {
  const { open, session, parse } = fixture()
  const text = '[说明][x]\n\n' + raw + '\n\n[x]: https://example.test/\n'
  open(text)
  const first = session.blocks[0]!
  parse.flush()
  expect(session.blocks[0]).not.toBe(first)
  expect(session.blocks[0]!.id).toBe(first.id)
  expect(session.originals.get(first.id)).toBe(first.raw)
  expect(session.originals.size).toBe(session.blocks.length)
  expect(serialize(session.blocks)).toBe(text)
})

test('清理占位时重置任务，即使仍持有原块表也不再发布完成通知', () => {
  const { open, parse, events } = fixture({
    onDrop(id) { if (id === 'pending') parse.reset() },
  })
  open(raw)
  parse.flush()
  expect(events).toEqual([])
})
