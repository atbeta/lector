import { expect, test } from 'bun:test'
import { serialize } from '@lector/core'
import { createDocumentLifecycle } from '../src/documentLifecycle.ts'
import { createDocumentModes } from '../src/documentModes.ts'
import { createDocumentSession } from '../src/documentSession.ts'
import { createProgressiveParse } from '../src/progressiveParse.ts'

const longText = ('甲'.repeat(400) + '\n\n').repeat(240) + '尾段'

/** 使用真实块表、分片解析和切档流程。只模拟视图与内存预算，手动控制后台调度。 */
function fixture(budget: 'normal' | 'bytes' | 'blocks' = 'normal') {
  const session = createDocumentSession()
  const tasks = new Set<() => void>()
  const events: string[] = []
  const source = { active: false, mounted: '', text: '', disk: '' }
  let large = false
  const parsing = createProgressiveParse({
    session,
    schedule(run) { tasks.add(run); return () => tasks.delete(run) },
    yieldDelay: () => 0,
    onDrop() {}, onBatch() {}, onStatus() {}, onOutline() {}, onComplete() {},
  })
  const shared = { session, parsing, refreshDirty() {}, notifyView() {} }
  const modes = createDocumentModes({
    ...shared,
    isLarge: () => large,
    closeFindBar() {},
    sourceEditor: {
      isActive: () => source.active,
      mountedText: () => source.mounted,
      mount(text, disk) {
        events.push('mount')
        source.active = true
        source.mounted = source.text = text
        source.disk = disk
      },
      destroy(keep) {
        if (source.active) events.push(keep ? 'detach' : 'discard')
        source.active = false
        source.text = ''
      },
    },
    renderer: {
      render: async done => { events.push('blocks'); done() },
      forget: id => events.push('forget ' + id),
      reset() {}, detach() {},
    },
    focus: { finalizeFocused() {}, release() {}, defocus() {} },
    history: {
      captureMode: () => ({ text: source.active ? source.text : serialize(session.blocks), commit() {} }),
      retainBlocks: ids => events.push('retain ' + [...ids].join(',')),
      reset() {},
    },
  })
  const lifecycle = createDocumentLifecycle({
    ...shared, modes,
    contentEl: { scrollTop: 0, replaceChildren() {} } as HTMLElement,
    parsing: {
      beginOpen(text) { events.push('parse'); return parsing.beginOpen(text) },
      start: parsing.start,
    },
    large: {
      configure(_text, bytes) {
        events.push('size ' + bytes)
        large = budget === 'bytes'
        return large
      },
      overBlockBudget() {
        large = budget === 'blocks'
        return large
      },
      mountLargeDocument() { events.push('large') },
      beginWordCount() { events.push('count') },
      destroy() { large = false },
    },
    focusBlock() {},
    beginMode() {},
  })
  return { session, tasks, events, source, modes, ...lifecycle }
}

test('大文件预检跳过解析，首屏超预算则不提交块表和尾部任务', async () => {
  for (const limit of ['bytes', 'blocks'] as const) {
    const { session, tasks, events, modes, loadSession } = fixture(limit)
    loadSession('/long.md', longText, 1, 42)
    await modes.setViewMode('read')
    await modes.render()
    expect(events).toEqual(limit === 'bytes' ? ['size 42', 'large'] : ['size 42', 'parse', 'large'])
    expect(session.blocks).toHaveLength(0)
    expect(tasks.size).toBe(0)
    expect(modes.getViewMode()).toBe('source')
  }
})

test('进入源码时分别传递当前正文和磁盘基线，未改动往返沿用原块', async () => {
  const { session, events, source, modes, loadSession } = fixture()
  loadSession('/a.md', '\uFEFF甲\r\n\r\n乙')
  const blocks = session.blocks
  blocks[0]!.raw = '更新'
  blocks[0]!.dirty = true
  await modes.setViewMode('source')
  await modes.render()
  expect(events.filter(e => e === 'mount')).toHaveLength(1)
  expect(source.text).toBe('更新\n\n乙')
  expect(source.disk).toBe('甲\n\n乙')
  await modes.setViewMode('edit')
  expect(session.blocks).toBe(blocks)
})

test('源码改动后重建块表，只保留未变块的预览和历史', async () => {
  const { session, events, source, modes, loadSession } = fixture()
  loadSession('/a.md', '甲\n\n乙')
  const ids = session.blocks.map(b => b.id)
  await modes.setViewMode('source')
  source.text = '甲\n\n丙'
  await modes.setViewMode('read')
  expect(serialize(session.blocks)).toBe('甲\n\n丙')
  expect(events).toContain('forget ' + ids.at(-1))
  expect(events).toContain('retain ' + ids.slice(0, -1).join(','))
  expect(session.structuralDirty).toBe(true)
})

test('停在源码档加载长文时暂停尾部，切回只恢复一份，整篇还原则取消旧任务', async () => {
  const { session, tasks, modes, loadSession } = fixture()
  await modes.setViewMode('source')
  loadSession('/long.md', longText)
  expect(tasks.size).toBe(0)
  expect(session.blocks.at(-1)?.kind).toBe('pending')
  await modes.setViewMode('read')
  expect(tasks.size).toBe(1)
  const [stale] = tasks
  modes.restoreBlocks('草稿')
  expect(tasks.size).toBe(0)
  stale!()
  expect(serialize(session.blocks)).toBe('草稿')
})

test('关闭时直接丢弃旧源码，空态重绘不挂载，重开同路径只读取新磁盘内容', async () => {
  const { events, source, modes, loadSession, resetDocument } = fixture()
  loadSession('/a.md', '甲')
  await modes.setViewMode('source')
  source.text = '旧输入'
  events.length = 0
  resetDocument()
  await modes.render()
  expect(events).toEqual(['discard'])
  loadSession('/a.md', '乙')
  expect(source.text).toBe('乙')
  expect(source.disk).toBe('乙')
})
