import { expect, test } from 'bun:test'
import { EditorState, Facet, Transaction } from '@codemirror/state'
import { history, redo, redoDepth, undo, undoDepth } from '@codemirror/commands'
import { detachHistory, remountState, reusableHistory } from '../src/cmHistory.ts'

test('原文没变就还用原来的撤销栈', () => {
  let state = EditorState.create({ doc: '甲', extensions: [history()] })
  state = state.update({
    changes: { from: 1, insert: '乙' },
    annotations: Transaction.userEvent.of('input'),
  }).state
  expect(state.doc.toString()).toBe('甲乙')
  expect(undoDepth(state)).toBeGreaterThan(0)
  expect(reusableHistory(state, '甲乙')).toBe(state)
})

test('外面改过原文就不用旧撤销栈', () => {
  const state = EditorState.create({ doc: '甲乙', extensions: [history()] })
  expect(reusableHistory(state, '甲')).toBeUndefined()
  expect(reusableHistory(undefined, '甲')).toBeUndefined()
})

test('混合换行 / CRLF 原文也能接回撤销栈（按 CM 口径比）', () => {
  // CM 装载时已把行尾规整成 LF：拿 raw 直接比字符串会让这类文件永远接不回历史。
  const state = EditorState.create({ doc: '甲\n乙' })
  expect(reusableHistory(state, '甲\r\n乙')).toBe(state)
  expect(reusableHistory(state, '甲\n乙')).toBe(state)
  expect(reusableHistory(state, '甲\r\n丙')).toBeUndefined()
})

test('复用旧状态挂新视图：新配置生效，撤销深度保留', () => {
  // 直接拿整份旧 EditorState 建视图会把旧挂载的扩展（闭包、keymap、语言）
  // 原样接回来，本次传入的配置静默失效——F7 的回归点。
  let state = EditorState.create({ doc: '甲', extensions: [history()] })
  state = state.update({
    changes: { from: 1, insert: '乙' },
    annotations: Transaction.userEvent.of('input'),
  }).state
  const marker = Facet.define<string, string>({ combine: (v) => v[0] ?? '' })
  const next = remountState(state, '甲乙', [history(), marker.of('new-config')])
  expect(next.doc.toString()).toBe('甲乙')
  // 新挂法的扩展必须在场（旧 state 里没有这个 facet）
  expect(next.facet(marker)).toBe('new-config')
  // 历史字段要从旧状态搬过来
  expect(undoDepth(next)).toBeGreaterThan(0)
})

test('旧状态搬不动就退化成全新状态，不把挂载卡死', () => {
  // 没有 history 字段的旧状态就按当前配置重建，
  // 编辑面必须仍然可用（非核心能力降级，不阻塞核心）。
  const state = EditorState.create({ doc: '甲乙' })
  const next = remountState(state, '甲乙', [history()])
  expect(next.doc.toString()).toBe('甲乙')
})

test('重挂时自行核对正文，过期状态不能覆盖新内容和选区', () => {
  const saved = EditorState.create({ doc: '旧', extensions: history() }).update({
    changes: { from: 1, insert: '内容' },
    selection: { anchor: 3 },
  }).state
  const next = remountState(saved, '新', history())
  expect(next.doc.toString()).toBe('新')
  expect(next.selection.main.head).toBe(0)
  expect(undoDepth(next)).toBe(0)
})

test('同一正文重挂沿用不可变文本、选区和双向历史，不序列化全文', () => {
  let state = EditorState.create({ doc: 'a\r\nb\rc', extensions: history() })
  state = state.update({ changes: { from: 0, insert: '甲' }, selection: { anchor: 3, head: 1 } }).state
  state = state.update({ changes: { from: 6, insert: '乙' }, userEvent: 'input.paste' }).state
  const dispatch = (tr: Transaction) => { state = tr.state }
  expect(undo({ state, dispatch })).toBe(true)
  const previous = state
  state = remountState(previous, '甲a\r\nb\rc', history())
  expect(state.doc).toBe(previous.doc)
  expect(state.selection.main.anchor).toBe(3)
  expect(state.selection.main.head).toBe(1)
  expect(undoDepth(state)).toBe(1)
  expect(redoDepth(state)).toBe(1)
  expect(redo({ state, dispatch })).toBe(true)
  expect(state.doc.toString()).toBe('甲a\nb\nc乙')
  expect(previous.doc.toString()).toBe('甲a\nb\nc')
})

test('切档前后的连续输入不能并成一笔撤销', () => {
  const type = (state: EditorState, insert: string, time: number) => state.update({
    changes: { from: state.doc.length, insert },
    userEvent: 'input.type',
    annotations: Transaction.time.of(time),
  }).state
  const saved = type(EditorState.create({ extensions: history() }), 'a', 10000)
  expect(undoDepth(type(saved, 'b', 10001))).toBe(1)
  const next = type(remountState(saved, 'a', history()), 'b', 10001)
  expect(undoDepth(next)).toBe(2)
  let text = ''
  undo({ state: next, dispatch: tr => { text = tr.newDoc.toString() } })
  expect(text).toBe('a')
})

test('卸载时只保留双向历史、选区和正文，不持有旧扩展；异文重挂拒绝旧历史', () => {
  const marker = Facet.define<string>()
  let state = EditorState.create({ doc: 'a\r\nb', extensions: [history(), marker.of('old')] })
  state = state.update({ changes: { from: 0, insert: '1' }, selection: { anchor: 3, head: 1 } }).state
  state = state.update({ changes: { from: 4, insert: '2' }, userEvent: 'input.paste' }).state
  undo({ state, dispatch: tr => { state = tr.state } })
  const saved = detachHistory(state)!
  expect(saved.facet(marker)).toEqual([])
  expect(saved.doc).toBe(state.doc)
  expect(saved.selection.eq(state.selection)).toBe(true)
  expect([undoDepth(saved), redoDepth(saved)]).toEqual([1, 1])
  const same = remountState(saved, '1a\r\nb', [history(), marker.of('fresh')])
  expect(same.facet(marker)).toEqual(['fresh'])
  expect([undoDepth(same), redoDepth(same)]).toEqual([1, 1])
  const other = remountState(saved, 'changed', history())
  expect([undoDepth(other), redoDepth(other)]).toEqual([0, 0])
  expect(detachHistory(EditorState.create())).toBeUndefined()
})
