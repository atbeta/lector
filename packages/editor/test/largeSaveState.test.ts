import { expect, test } from 'bun:test'
import { EditorState } from '@codemirror/state'
import { createLargeSaveState } from '../src/largeSaveState.ts'

function fixture(raw: string) {
  const save = createLargeSaveState(raw)
  let state = EditorState.create({ doc: raw })
  let disk = raw
  return {
    edit(from: number, to: number, insert: string) {
      const tr = state.update({ changes: { from, to, insert } })
      state = tr.state
      save.changed(tr.changes.desc)
    },
    capture: () => save.saveText(state.doc, disk),
    accept(text: string, sameRevision: boolean) {
      disk = text
      save.markSaved(state.doc, text, sameRevision)
    },
    dirty: save.isDirty,
  }
}

test('混合行尾跨多次保存，快照无副作用，同版回执换基线后仍保留未改行尾', () => {
  const raw = '甲\r\n乙\n丙\r丁'
  const file = fixture(raw)
  expect(file.capture()).toBe(raw)
  expect(file.dirty()).toBe(false)
  file.edit(2, 3, '一\n二')
  const first = file.capture()
  expect(first).toBe('甲\r\n一\n二\n丙\r丁')
  expect(file.capture()).toBe(first)
  expect(file.dirty()).toBe(true)
  file.accept(first, true)
  expect(file.dirty()).toBe(false)
  file.edit(6, 7, '三')
  expect(file.capture()).toBe('甲\r\n一\n二\n三\r丁')
})

test('旧修订写盘后继续跟踪未提交的插删，不能提前重置混合行尾映射', () => {
  const file = fixture('A\r\nB\nC\rD')
  file.edit(0, 1, 'first')
  const writing = file.capture()
  file.edit(6, 7, 'B\nnew')
  file.accept(writing, false)
  expect(file.dirty()).toBe(true)
  expect(file.capture()).toBe('first\r\nB\nnew\nC\rD')
  file.edit(0, 5, 'A')
  const latest = file.capture()
  expect(latest).toBe('A\r\nB\nnew\nC\rD')
  file.accept(latest, true)
  expect(file.dirty()).toBe(false)
})

test('写盘中改动后又退回相同内容，回执按实际快照清脏', () => {
  const file = fixture('a\r\nb\nc')
  file.edit(0, 1, 'A')
  const writing = file.capture()
  file.edit(2, 3, 'B')
  file.edit(2, 3, 'b')
  file.accept(writing, false)
  expect(file.dirty()).toBe(false)
  expect(file.capture()).toBe('A\r\nb\nc')
})
