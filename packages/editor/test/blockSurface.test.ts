import { expect, test } from 'bun:test'
import { EditorState, type TransactionSpec } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import { applyEncoding, createSourceDocument, parseBlocks } from '@lector/core'
import { createActiveSurface } from '../src/activeSurface.ts'
import { createBlockSurface } from '../src/blockSurface.ts'
import { openBlockTable, rebuildBlockTable } from '../src/blockTable.ts'
import { createBlockText } from '../src/blockText.ts'
import { createDocumentSession, documentVersion, resetSession } from '../src/documentSession.ts'
import { acceptSave } from '../src/saveSnapshot.ts'

function fixture(raw: string, view: EditorView | null = null, hooks: {
  mounted?(): boolean
  flush?(): void
  changed?(): void
} = {}) {
  const session = createDocumentSession()
  resetSession(session, createSourceDocument('/t/doc.md', raw, 0))
  openBlockTable(session, parseBlocks(session.source!.text))
  if (view) session.focusedId = session.blocks[0]!.id
  const text = createBlockText(session)
  const events: string[] = []
  const invalidated: string[] = []
  function markDirty() {
    session.revision++
    events.push(surface.saveText())
    hooks.changed?.()
  }
  const surface = createBlockSurface({
    session, text, contentEl: {} as HTMLElement,
    focus: {
      getView: () => view,
      invalidate: id => { invalidated.push(id) },
      undoHistory: () => false,
      redoHistory: () => false,
    },
    operations: {
      appendImageParagraph: md => { events.push('append ' + md) },
    },
    markDirty,
    blocksMounted: () => hooks.mounted?.() ?? true,
    flushParsing() {
      events.push('flush')
      hooks.flush?.()
    },
    scrollTo: () => {},
    restoreBlocks: value => { rebuildBlockTable(session, value) },
    render: async () => { events.push('render') },
  })
  const find = surface.findTarget()
  if (find?.kind !== 'blocks') throw new Error('块档缺少查找接口')
  return { session, surface, find, events, invalidated }
}

const regex = { caseSensitive: true, wholeWord: false, regex: true }

test('全部替换只清理改动块的历史，订阅者一次读到所有捕获组的替换结果', () => {
  const { surface, find, events, invalidated } = fixture('甲1\n\n中间\n\n甲2')
  const changed = find.getBlocks().filter(b => b.raw.includes('甲'))
  find.replaceAll('甲(\\d)', '乙$1', regex)
  expect(invalidated).toEqual(changed.map(b => b.id))
  expect(events).toEqual(['乙1\n\n中间\n\n乙2', 'render'])
  expect(surface.isDirty()).toBe(true)
})

test('无效正则、同值替换或尾部未解析时均不改写部分正文', () => {
  const { surface, find, session, events, invalidated } = fixture('甲\n\n乙')
  find.replaceAll('[', '丙', regex)
  find.replaceAll('甲', '$&', regex)
  session.blocks.at(-1)!.kind = 'pending'
  find.replaceAll('甲', '丙', regex)
  expect(surface.saveText()).toBe('甲\n\n乙')
  expect(invalidated).toEqual([])
  expect(events).toEqual([])
})

test('图片占位只替换第一处，保存回执不能抹掉后续写回', () => {
  const { surface, session } = fixture('TOKEN\n\nTOKEN')
  expect(surface.replaceText('TOKEN', '$&.png')).toBe(true)
  const snapshot = surface.captureSave(documentVersion(session))
  expect(snapshot.text).toBe('$&.png\n\nTOKEN')
  expect(surface.replaceText('TOKEN', '$$.png')).toBe(true)
  expect(acceptSave(session, snapshot, '/t/doc.md', 1)).toBe(true)
  surface.markSaved(snapshot)
  expect(surface.text()).toBe('$&.png\n\n$$.png')
  expect(surface.isDirty()).toBe(true)
  expect(surface.restoreWhole(snapshot.text)).toBe(true)
  expect(surface.isDirty()).toBe(false)
})

test('无聚焦块时追加图片，未找到占位或同值写回都不重复渲染', () => {
  const { surface, events } = fixture('TOKEN')
  expect(surface.capturePaste()).toBeNull()
  surface.insertAtCaret('![](a.png)')
  expect(surface.replaceText('missing', 'b')).toBe(false)
  expect(surface.replaceText('TOKEN', 'TOKEN')).toBe(true)
  expect(events).toEqual(['append ![](a.png)'])
})

test('聚焦时通过 CM 事务插入和替换，光标位置按归一化后的行尾计算', () => {
  let state = EditorState.create()
  let dispatches = 0
  const view = {
    get state() { return state },
    dispatch(spec: TransactionSpec) {
      state = state.update(spec).state
      dispatches++
    },
  } as EditorView
  const { surface, events } = fixture('', view)
  surface.insertAtCaret('图\r\nTOKEN')
  expect(state.selection.main.head).toBe('图\nTOKEN'.length)
  expect(surface.replaceText('TOKEN', 'TOKEN')).toBe(true)
  expect(surface.replaceText('TOKEN', '$&.png')).toBe(true)
  expect(state.doc.toString()).toBe('图\n$&.png')
  expect(dispatches).toBe(2)
  expect(events).toEqual([])
})

/** 跨档回执使用真实的块表，整篇 CM 只记录收到的原文和版本比较结果。 */
function activeFixture() {
  const { session, surface: blocks } = fixture('old')
  const saved: Array<string | boolean | undefined> = []
  let mounted = blocks.kind
  let sourceText = 'old'
  const shared = {
    getView: () => null, isDirty: () => true, revealFind() {}, clearFind() {},
  }
  const surface = createActiveSurface({
    session, blocks,
    sourceEditor: {
      ...shared, isActive: () => mounted === 'source',
      getView: () => mounted === 'source' ? {} as EditorView : null,
      text: () => sourceText, saveText: () => sourceText,
      replaceAll(raw) { sourceText = raw },
      markSaved(text, sameRevision) { saved.push(text, sameRevision) },
    },
    large: {
      ...shared, isActive: () => mounted === 'large',
      largeText() { throw new Error('判脏时不应读取大文件全文') },
      saveText: () => 'large',
      markSaved(sameRevision, text) { saved.push(sameRevision, text) },
    },
  })
  return { surface, session, saved, mount(kind: typeof mounted) { mounted = kind } }
}

test('块档开始保存，源码档接收回执时仍保留后续编辑', () => {
  const { surface, mount, session, saved } = activeFixture()
  const snapshot = surface().captureSave(documentVersion(session))
  mount('source')
  expect(surface().restoreWhole('new')).toBe(true)
  session.revision++
  expect(acceptSave(session, snapshot, '/t/doc.md', 1)).toBe(true)
  surface().markSaved(snapshot)
  expect(saved).toEqual(['old', false])
  expect(surface().saveText()).toBe('new')
})

test('源码档写盘后回到挂载原文，旧块表必须和新磁盘基线比较', () => {
  const { surface, mount, session, saved } = activeFixture()
  const blocks = surface()
  mount('source')
  surface().restoreWhole('new')
  const snapshot = surface().captureSave(documentVersion(session))
  expect(acceptSave(session, snapshot, '/t/doc.md', 1)).toBe(true)
  surface().markSaved(snapshot)
  surface().restoreWhole('old')
  mount('blocks')
  expect(surface()).toBe(blocks)
  expect(saved).toEqual(['new', true])
  expect(surface().isDirty()).toBe(true)
  surface().replaceText('old', 'new')
  expect(surface().isDirty()).toBe(false)
})

test('大文件按快照修订号移交保存结果，判脏和拒绝整篇回放都不拼全文', () => {
  const { surface, mount, session, saved } = activeFixture()
  mount('large')
  const snapshot = surface().captureSave(documentVersion(session))
  expect(snapshot.text).toBe('large')
  surface().markSaved(snapshot)
  session.revision++
  surface().markSaved(snapshot)
  expect(saved).toEqual([true, 'large', false, 'large'])
  expect(surface().isDirty()).toBe(true)
  expect(surface().restoreWhole('unexpected')).toBe(false)
})

test('空目标不写入块首，空插入不新增段落', () => {
  const { surface, events } = fixture('原文')
  expect(surface.replaceText('', '前缀')).toBe(false)
  surface.insertAtCaret('')
  expect(surface.saveText()).toBe('原文')
  expect(events).toEqual([])
})

test('排空尾部时重开同路径或切到整篇视图，旧占位替换不能落到新正文', () => {
  for (const reopen of [true, false]) {
    let mounted = true
    const { surface, events, session } = fixture('TOKEN', null, {
      mounted: () => mounted,
      flush() {
        if (reopen) resetSession(session, createSourceDocument('/t/doc.md', 'TOKEN', 0))
        else mounted = false
        openBlockTable(session, parseBlocks('TOKEN'))
      },
    })
    session.blocks[0]!.kind = 'pending'
    expect(surface.replaceText('TOKEN', '错误写回')).toBe(false)
    expect(surface.saveText()).toBe('TOKEN')
    expect(events).toEqual(['flush'])
  }
})

test('旧查找目标在切档或同一路径重开后不能读取和批量替换当前块表', () => {
  let mounted = true
  const { find, surface, events, session } = fixture('abc', null, { mounted: () => mounted })
  mounted = false
  expect(find.getBlocks()).toEqual([])
  find.replaceAll('a', 'b', regex)
  resetSession(session, createSourceDocument('/t/doc.md', 'abc', 0))
  openBlockTable(session, parseBlocks('abc'))
  mounted = true
  find.replaceAll('a', 'c', regex)
  expect(find.getBlocks()).toEqual([])
  expect(surface.saveText()).toBe('abc')
  expect(events).toEqual([])
})

test('统一 CRLF 文件的多行目标和批量替换使用内部行尾，编码时只还原一次', () => {
  const { session, surface, find } = fixture('\uFEFF甲\r\n乙\r\n\r\n丙')
  expect(surface.replaceText('甲\r\n乙', 'A\r\nB')).toBe(true)
  find.replaceAll('(丙)', '$1\r\n丁', regex)
  expect(surface.saveText()).toBe('A\nB\n\n丙\n丁')
  expect(applyEncoding(session.source!, surface.saveText())).toBe('\uFEFFA\r\nB\r\n\r\n丙\r\n丁')
})

test('混合行尾只改目标切片，替换串里的回车和美元符号原样保留', () => {
  const { surface, find } = fixture('甲\r\n乙\n\n丙\r丁')
  expect(surface.replaceText('乙', 'A\r\n$&')).toBe(true)
  find.replaceAll('丙', 'B\rC', regex)
  expect(surface.saveText()).toBe('甲\r\nA\r\n$&\n\nB\rC\r丁')
})

test('块承载已卸载时不插入、不替换、不恢复旧正文', () => {
  const { surface, events } = fixture('TOKEN', null, { mounted: () => false })
  surface.insertAtCaret('new')
  expect(surface.replaceText('TOKEN', 'new')).toBe(false)
  expect(surface.restoreWhole('new')).toBe(false)
  expect(surface.saveText()).toBe('TOKEN')
  expect(events).toEqual([])
})

test('变更通知同步换文档后，单块、批量和整篇写入都不再绘制新会话', () => {
  for (const edit of ['single', 'batch', 'whole']) {
    const { surface, session, find, events } = fixture('TOKEN', null, {
      changed() {
        resetSession(session, createSourceDocument('/t/doc.md', 'new', 0))
        openBlockTable(session, parseBlocks('new'))
      },
    })
    if (edit === 'single') surface.replaceText('TOKEN', 'changed')
    if (edit === 'batch') find.replaceAll('TOKEN', 'changed', regex)
    if (edit === 'whole') surface.restoreWhole('changed')
    expect(surface.saveText()).toBe('new')
    expect(events).toEqual(['changed'])
  }
})

test('排空后即使同值也要画出尾部，只有实际修改才清历史并通知一次', () => {
  for (const replacement of ['TOKEN', 'new']) {
    const { surface, session, events, invalidated } = fixture('TOKEN', null, {
      flush() { openBlockTable(session, parseBlocks('TOKEN')) },
    })
    session.blocks[0]!.kind = 'pending'
    expect(surface.replaceText('TOKEN', replacement)).toBe(true)
    const changed = replacement !== 'TOKEN'
    expect(events).toEqual(changed ? ['flush', 'new', 'render'] : ['flush', 'render'])
    expect(invalidated).toEqual(changed ? [session.blocks[0]!.id] : [])
    expect(session.revision).toBe(changed ? 1 : 0)
  }
})

test('同一视图和选区仍存在时，卸载或重开也会取消先前捕获的粘贴', () => {
  let mounted = true
  const view = {
    state: EditorState.create({ doc: 'abc' }),
    dispatch(_spec: TransactionSpec): void { throw new Error('旧粘贴不应分派事务') },
  } as EditorView
  const { session, surface } = fixture('abc', view, { mounted: () => mounted })
  const paste = surface.capturePaste()
  expect(paste).not.toBeNull()
  mounted = false
  paste!('stale')
  expect(surface.capturePaste()).toBeNull()
  mounted = true
  resetSession(session, createSourceDocument('/t/doc.md', 'abc', 0))
  paste!('stale')
})
