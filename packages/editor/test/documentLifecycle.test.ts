import { expect, test } from 'bun:test'
import { serialize } from '@lector/core'
import { createDocumentLifecycle } from '../src/documentLifecycle.ts'
import { createDocumentModes } from '../src/documentModes.ts'
import { createDocumentSession } from '../src/documentSession.ts'
import { createLargeDocument, HARD_MAX_BYTES, MAX_IR_BLOCKS } from '../src/largeDocument.ts'
import { createProgressiveParse } from '../src/progressiveParse.ts'

const longText = ('甲'.repeat(400) + '\n\n').repeat(240) + '尾段'

/** 使用真实块表、分片解析和切档流程。只模拟视图和采样密度，手动控制后台调度。 */
function fixture({ dense = false, onStep = () => {} }: {
  dense?: boolean
  onStep?(step: string): void
} = {}) {
  const session = createDocumentSession()
  const tasks = new Set<() => void>()
  const events: string[] = []
  const source = { active: false, mounted: '', text: '', disk: '' }
  const contentEl = { scrollTop: 50, replaceChildren() { onStep('clear') } } as HTMLElement
  const large = createLargeDocument({
    contentEl, getSourceText: () => session.source?.text ?? '', onDirty() {}, onScroll() {},
  })
  const parsing = createProgressiveParse({
    session,
    schedule(run) { tasks.add(run); return () => tasks.delete(run) },
    yieldDelay: () => 0,
    onDrop() {}, onBatch() {}, onStatus() {}, onOutline() {}, onComplete() {},
  })
  const shared = { session, parsing, refreshDirty: () => onStep('dirty'), notifyView: onStep }
  const modes = createDocumentModes({
    ...shared,
    isLarge: large.isActive,
    closeFindBar: () => onStep('closeFind'),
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
    focus: {
      finalizeFocused() {}, defocus() {},
      release() {
        session.focusedId = null
        onStep('release')
      },
    },
    history: {
      captureMode: () => ({ text: source.active ? source.text : serialize(session.blocks), commit() {} }),
      retainBlocks: ids => events.push('retain ' + [...ids].join(',')),
      reset() {},
    },
  })
  const lifecycle = createDocumentLifecycle({
    ...shared, modes,
    contentEl,
    parsing: {
      beginOpen(text) {
        events.push('parse')
        const head = parsing.beginOpen(text)
        if (dense) head.headBlocks = MAX_IR_BLOCKS
        return head
      },
      start: parsing.start,
    },
    large: {
      ...large,
      mountLargeDocument() { events.push('large') },
      beginWordCount() { events.push('count') },
    },
    beginMode: () => onStep('history'),
  })
  return { session, tasks, events, source, modes, large, contentEl, ...lifecycle }
}

test('大文件预检跳过解析，首屏超预算则不提交块表和尾部任务', async () => {
  for (const limit of ['bytes', 'blocks'] as const) {
    const { session, tasks, events, modes, large, loadSession } = fixture({ dense: limit === 'blocks' })
    const bytes = limit === 'bytes' ? HARD_MAX_BYTES + 1 : 42
    loadSession('/long.md', longText, 1, bytes)
    expect(large.getInfo().bytes).toBe(bytes)
    await modes.setViewMode('read')
    await modes.render()
    expect(events).toEqual(limit === 'bytes' ? ['large'] : ['parse', 'large'])
    expect(session.blocks).toHaveLength(0)
    expect(tasks.size).toBe(0)
    expect(modes.getViewMode()).toBe('source')
  }
})

test('按原始字节分流，首屏使用规范化正文，重开后重新计算预算和基线', () => {
  const steps: string[] = []
  const { session, tasks, events, contentEl, large, loadSession } = fixture({ onStep: step => steps.push(step) })
  loadSession('/a.md', '\uFEFF甲\r\n乙', 12)
  expect(large.getInfo()).toEqual({ bytes: 11, totalLines: 2, words: null })
  expect(serialize(session.blocks)).toBe('甲\n乙')
  expect(contentEl.scrollTop).toBe(0)
  expect(steps).toEqual(['closeFind', 'release', 'resetOutline', 'clear', 'history',
    'dirty', 'restoreReadingPosition', 'renderOutline'])

  events.length = steps.length = 0
  loadSession('/a.md', longText, 13, HARD_MAX_BYTES)
  expect(events).toEqual(['parse', 'count', 'blocks'])
  expect(tasks.size).toBe(1)
  const [stale] = tasks
  loadSession('/a.md', '乙', 14, HARD_MAX_BYTES + 1)
  expect(tasks.size).toBe(0)
  expect(steps.filter(step => step === 'history')).toHaveLength(1)
  expect(session.originals.size).toBe(0)
  expect(large.isActive()).toBe(true)
  stale!()
  expect(session.blocks).toHaveLength(0)
  expect(session.source?.text).toBe('乙')
})

test('从大文件档或编辑档重开空白文档只绘制一次块表，首段有初始焦点', () => {
  const { loadSession, events, modes, session, large } = fixture()
  loadSession('/a.md', '大文件', 1, HARD_MAX_BYTES + 1)
  for (const raw of ['', '\uFEFF  \r\n']) {
    events.length = 0
    loadSession('/a.md', raw)
    expect(large.isActive()).toBe(false)
    expect(events).toEqual(['parse', 'blocks'])
    expect(modes.getViewMode()).toBe('edit')
    expect(session.focusedId).toBe(session.blocks[0]!.id)
    expect(session.revision).toBe(0)
  }
})

test('大文件锁定源码档的通知中重开普通文档，不再挂载旧大文件', () => {
  const app = fixture({
    onStep(step) {
      if (step === 'onModeChange') app.loadSession('/a.md', '新正文', 2)
    },
  })
  app.loadSession('/a.md', '旧正文', 1, HARD_MAX_BYTES + 1)
  expect(app.events).toEqual(['parse', 'mount'])
  expect(app.source.text).toBe('新正文')
  expect(app.large.isActive()).toBe(false)
  expect(app.large.getInfo().bytes).toBe(9)
})

test('清理旧视图时重开同一路径，外层关闭不能撤掉新文档的尾部任务', () => {
  for (const step of ['closeFind', 'release']) {
    let armed = false
    const app = fixture({
      onStep(event) {
        if (!armed || event !== step) return
        armed = false
        app.loadSession('/a.md', longText, 2)
      },
    })
    app.loadSession('/a.md', '旧文档', 1)
    armed = true
    app.resetDocument()
    expect(app.session.source?.mtimeMs).toBe(2)
    expect(app.session.blocks.at(-1)?.kind).toBe('pending')
    expect(app.tasks.size).toBe(1)
    expect(app.large.getInfo().bytes).toBe(new Blob([longText]).size)
  }
})

test('首屏清理、切档或通知期间重开，以最新块表为准，只发布一次最终大纲', () => {
  for (const step of ['resetOutline', 'clear', 'onModeChange', 'dirty', 'restoreReadingPosition']) {
    let reopened = false
    let outlines = 0
    const app = fixture({
      onStep(event) {
        if (event === 'renderOutline') outlines++
        if (!reopened && event === step) {
          reopened = true
          app.loadSession('/a.md', '新正文', 2)
        }
      },
    })
    app.loadSession('/a.md', step === 'onModeChange' ? '' : longText, 1)
    expect(serialize(app.session.blocks)).toBe('新正文')
    expect(app.session.focusedId).toBeNull()
    expect(app.tasks.size).toBe(0)
    expect(outlines).toBe(1)
    expect(app.events.filter(e => e === 'blocks')).toHaveLength(
      step === 'dirty' || step === 'restoreReadingPosition' ? 2 : 1)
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
