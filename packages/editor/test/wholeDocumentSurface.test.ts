import { expect, test } from 'bun:test'
import { history } from '@codemirror/commands'
import { EditorState, Transaction, type TransactionSpec } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import { createWholeDocumentSurface } from '../src/wholeDocumentSurface.ts'

function fixture(kind: 'source' | 'large') {
  const calls: string[] = []
  let state = EditorState.create({ doc: 'a\nb\nc', extensions: history() })
  const view = {
    get state() { return state },
    scrollDOM: {} as HTMLElement,
    dispatch(tr: Transaction | TransactionSpec) {
      state = tr instanceof Transaction ? tr.state : state.update(tr).state
    },
  } as EditorView
  let mounted = true
  const surface = createWholeDocumentSurface({
    kind,
    view: () => mounted ? view : null,
    text() { calls.push('text'); return state.doc.toString() },
    saveText() { calls.push('save'); return 'a\r\nb\nc' },
    isDirty: () => true,
    markSaved(snapshot) { calls.push(snapshot.text) },
    restoreWhole() { calls.push('restore'); return kind === 'source' },
    revealFind() { calls.push('reveal') },
    clearFind() { calls.push('clear') },
  })
  return { surface, calls, view, unmount() { mounted = false } }
}

for (const kind of ['source', 'large'] as const) {
  test(kind + ' 只按保存口径取一次快照，滚动容器、查找和撤销使用当前视图', () => {
    const { surface, calls, view } = fixture(kind)
    expect(surface.kind).toBe(kind)
    expect(surface.isDirty()).toBe(true)
    expect(surface.wholeView()).toBe(view)
    expect(surface.scroller()).toBe(view.scrollDOM)
    const snapshot = surface.captureSave({ sessionId: 2, revision: 3 })
    expect(snapshot).toEqual({ sessionId: 2, revision: 3, text: 'a\r\nb\nc' })
    surface.markSaved(snapshot)
    expect(calls).toEqual(['save', 'a\r\nb\nc'])
    expect(surface.undoHistory()).toBe(false)
    surface.insertAtCaret('x')
    expect(surface.text()).toBe('xa\nb\nc')
    expect(surface.undoHistory()).toBe(true)
    expect(surface.text()).toBe('a\nb\nc')
    expect(surface.redoHistory()).toBe(true)
    expect(surface.redoHistory()).toBe(false)
    const find = surface.findTarget()
    if (find?.kind !== 'source') throw new Error('缺少整篇查找')
    expect(find.getDoc()).toBe(view.state.doc)
    expect(surface.restoreWhole('new')).toBe(kind === 'source')
  })

  test(kind + ' 卸载后不再接受输入、选区粘贴、高亮和整篇恢复', () => {
    const { surface, calls, view, unmount } = fixture(kind)
    const paste = surface.capturePaste()!
    const find = surface.findTarget()
    if (find?.kind !== 'source') throw new Error('缺少整篇查找')
    unmount()
    paste('stale')
    find.reveal([{ start: 0, end: 1 }], 0)
    find.clear()
    surface.insertAtCaret('stale')
    expect(surface.replaceText('a', 'stale')).toBe(false)
    expect(surface.restoreWhole('stale')).toBe(false)
    expect(surface.undoHistory()).toBe(false)
    expect(surface.redoHistory()).toBe(false)
    expect(surface.capturePaste()).toBeNull()
    expect(surface.findTarget()).toBeNull()
    expect(surface.wholeView()).toBeNull()
    expect(surface.scroller()).toBeNull()
    expect(view.state.doc.toString()).toBe('a\nb\nc')
    expect(calls).toEqual([])
  })
}
