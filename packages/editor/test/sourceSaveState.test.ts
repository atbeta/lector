import { expect, test } from 'bun:test'
import { history, undoDepth } from '@codemirror/commands'
import { EditorState, type Transaction, type TransactionSpec } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import { replaceSourceBody, syncSourceBody } from '../src/sourceBody.ts'
import { createSourceSaveState } from '../src/sourceSaveState.ts'

function fixture(initial: string, disk = initial) {
  let state = EditorState.create({ doc: initial, extensions: history() })
  const save = createSourceSaveState(initial, disk)
  const pending: Transaction[] = []
  const view = {
    get state() { return state },
    dispatch(spec: TransactionSpec) {
      const transaction = state.update(spec)
      pending.push(transaction)
      state = transaction.state
    },
  } as EditorView
  function flush() {
    syncSourceBody(save, pending.splice(0))
  }
  function edit(from: number, to: number, insert: string) {
    view.dispatch({ changes: { from, to, insert } })
    flush()
  }
  return {
    view, edit, flush,
    replace: (raw: string) => replaceSourceBody(view, raw),
    dirty: save.isDirty,
    capture: () => save.saveText(state.doc),
    accept: (raw: string) => save.markSaved(state.doc, raw),
  }
}

test('源码档从脏块表挂载，撤回磁盘原文后按磁盘的混合行尾继续编辑', () => {
  const disk = '甲\r\n乙\n丙\r丁'
  const file = fixture('改\n乙\r\n丙\n丁', disk)
  expect(file.dirty()).toBe(true)
  expect(file.capture()).toBe('改\n乙\r\n丙\n丁')
  file.edit(0, 1, '甲')
  expect(file.dirty()).toBe(false)
  expect(file.capture()).toBe(disk)
  file.edit(4, 5, '末')
  expect(file.capture()).toBe('甲\r\n乙\n末\r丁')
})

test('同一轮更新按顺序应用恢复、选区和多处增量，只有手工编辑进入历史', () => {
  const file = fixture('旧\r\n正文')
  file.replace('A\rB\nC\r\nD')
  expect(undoDepth(file.view.state)).toBe(0)
  file.view.dispatch({ selection: { anchor: 1 } })
  file.view.dispatch({ changes: [{ from: 0, to: 1, insert: '甲' }, { from: 4, to: 5, insert: '乙' }] })
  file.view.dispatch({ changes: { from: 7, insert: '!' } })
  file.flush()
  expect(file.dirty()).toBe(true)
  expect(file.capture()).toBe('甲\rB\n乙\r\nD!')
  expect(undoDepth(file.view.state)).toBeGreaterThan(0)
})

test('恢复空文档也能重置行尾映射，后续输入没有旧快照残留', () => {
  const file = fixture('a\r\nb\nc')
  file.replace('')
  file.flush()
  expect(file.capture()).toBe('')
  expect(file.dirty()).toBe(true)
  file.edit(0, 0, 'x\ny')
  expect(file.capture()).toBe('x\ny')
})

test('恢复失败不会把未提交的行尾交给下次输入', () => {
  const file = fixture('a\r\nb\nc')
  const rejected = {
    state: file.view.state,
    dispatch(): void { throw new Error('rejected') },
  } as EditorView
  expect(() => replaceSourceBody(rejected, 'x\ny\rz')).toThrow('rejected')
  file.edit(2, 3, 'B')
  expect(file.capture()).toBe('a\r\nB\nc')
})

test('旧回执只推进磁盘基线，连续编辑保留尚未写盘的多处行尾映射', () => {
  const file = fixture('a\r\nb\nc\rd')
  file.edit(0, 1, 'first')
  const writing = file.capture()
  file.edit(6, 7, 'B\nmore')
  file.accept(writing)
  expect(file.dirty()).toBe(true)
  expect(file.capture()).toBe('first\r\nB\nmore\nc\rd')
  file.edit(0, 5, 'a')
  expect(file.capture()).toBe('a\r\nB\nmore\nc\rd')
  file.accept(file.capture())
  expect(file.dirty()).toBe(false)
  file.edit(9, 10, 'C')
  expect(file.capture()).toBe('a\r\nB\nmore\nC\rd')
})

test('相同 LF 正文的两个显式快照不能互相清脏，后续输入从新快照的行尾继续', () => {
  const file = fixture('a\r\nb\nc')
  const first = file.capture()
  file.replace('a\nb\r\nc')
  file.flush()
  file.accept(first)
  expect(file.dirty()).toBe(true)
  expect(file.capture()).toBe('a\nb\r\nc')
  file.edit(0, 1, 'A')
  file.edit(0, 1, 'a')
  expect(file.dirty()).toBe(true)
  expect(file.capture()).toBe('a\nb\r\nc')
  file.accept(file.capture())
  expect(file.dirty()).toBe(false)
  file.edit(2, 3, 'B')
  expect(file.capture()).toBe('a\nB\r\nc')
})

test('同版保存回执直接接回 CM 正文，不为判脏再次序列化全文', () => {
  const save = createSourceSaveState('one', 'one')
  const tr = EditorState.create({ doc: 'one' }).update({ changes: { from: 3, insert: '!' } })
  syncSourceBody(save, [tr])
  const snapshot = save.saveText(tr.newDoc)
  expect(snapshot).toBe('one!')
  Object.defineProperty(tr.newDoc, 'toString', {
    value() { throw new Error('重复读全文') },
  })
  save.markSaved(tr.newDoc, snapshot, true)
  expect(save.isDirty()).toBe(false)
  expect(save.saveText(tr.newDoc)).toBe(snapshot)
})
