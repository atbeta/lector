import { expect, test } from 'bun:test'
import { EditorState, type TransactionSpec } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import { createSourceDocument, parseBlocks } from '@lector/core'
import { createBlockSurface } from '../src/blockSurface.ts'
import { openBlockTable, rebuildBlockTable } from '../src/blockTable.ts'
import { createBlockText } from '../src/blockText.ts'
import { acceptSave, createDocumentSession, documentVersion, resetSession } from '../src/documentSession.ts'

function fixture(raw: string, view: EditorView | null = null) {
  const session = createDocumentSession()
  resetSession(session, createSourceDocument('/t/doc.md', raw, 0))
  openBlockTable(session, parseBlocks(raw))
  const text = createBlockText(session)
  const events: string[] = []
  const invalidated: string[] = []
  function markDirty() {
    session.revision++
    events.push(surface.saveText())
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
      setBlockRaw(block, value) {
        text.write(block, value)
        markDirty()
      },
    },
    markDirty,
    flushParsing: () => { events.push('flush') },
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
