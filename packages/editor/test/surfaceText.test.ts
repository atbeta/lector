import { expect, test } from 'bun:test'
import { history, undoDepth } from '@codemirror/commands'
import { EditorState, Transaction, type TransactionSpec } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import { captureViewPaste, insertIntoView, replaceInSlice, replaceInView } from '../src/surfaceText.ts'

function fixture(doc: string) {
  let state = EditorState.create({ doc, extensions: history() })
  const events: Transaction[] = []
  const view = {
    get state() { return state },
    dispatch(spec: TransactionSpec) {
      const tr = state.update(spec)
      state = tr.state
      events.push(tr)
    },
  } as EditorView
  return { view, events, text: () => state.doc.toString() }
}

test('光标插入沿用反向选区的活动端，空输入不折叠选区、不增加撤销记录', () => {
  const { view, events, text } = fixture('abcd')
  view.dispatch({ selection: { anchor: 3, head: 1 } })
  insertIntoView(view, '', true)
  expect(view.state.selection.main.anchor).toBe(3)
  expect(events).toHaveLength(1)
  insertIntoView(view, '甲\r\n💡', true)
  expect(text()).toBe('a甲\n💡bcd')
  expect(view.state.selection.main.head).toBe(5)
  expect(events.at(-1)!.scrollIntoView).toBe(true)
  expect(undoDepth(view.state)).toBe(1)
})

test('粘贴按原选区替换并独立记录一次事务，换行归一后光标使用 UTF-16 偏移', () => {
  const { view, events, text } = fixture('abcd')
  view.dispatch({ selection: { anchor: 3, head: 1 } })
  const paste = captureViewPaste(() => view)!
  paste('💡\r\n甲')
  paste('重复回调')
  expect(text()).toBe('a💡\n甲d')
  expect(view.state.selection.main.head).toBe(5)
  expect(events.at(-1)!.annotation(Transaction.userEvent)).toBe('input.paste')
  expect(undoDepth(view.state)).toBe(1)
})

test('未挂载、视图改变、正文改变或选区改变时，异步粘贴不写回', () => {
  expect(captureViewPaste(() => null)).toBeNull()
  const old = fixture('abc')
  let active = old.view
  const target = () => active
  const moved = captureViewPaste(target)!
  old.view.dispatch({ selection: { anchor: 1 } })
  moved('不能写入')
  const edited = captureViewPaste(target)!
  old.view.dispatch({ changes: { from: 3, insert: 'd' } })
  edited('不能写入')
  const remounted = captureViewPaste(target)!
  active = fixture('abcd').view
  remounted('不能写入')
  expect(old.text()).toBe('abcd')
  expect(active.state.doc.toString()).toBe('abcd')
  expect(old.events).toHaveLength(2)
})

test('拒绝空目标，未命中和等值替换不触发事务，美元符号按字面量保留', () => {
  const { view, events, text } = fixture('ab\ncd')
  expect(replaceInView(view, '', 'prefix')).toBe(false)
  expect(replaceInSlice('abc', '', 'prefix')).toBe('abc')
  expect(replaceInView(view, 'none', 'next')).toBe(false)
  expect(replaceInView(view, 'b\r\nc', 'b\rc')).toBe(true)
  expect(events).toHaveLength(0)
  expect(replaceInView(view, 'b\nc', '$&\r\n$$')).toBe(true)
  expect(text()).toBe('a$&\n$$d')
  expect(replaceInSlice('abcb', 'b', '$1')).toBe('a$1cb')
})

test('跨窗口、多行、超长目标和末尾命中与原生首处查找一致，定位不调用全文序列化', () => {
  for (const token of ['X', 'X\n💡Y', 'X' + '甲'.repeat(18000) + 'Y']) {
    for (const offset of [0, 16383, 16384, 32767, 40000]) {
      const prefix = 'a'.repeat(offset)
      const { view } = fixture(prefix + token + '\n' + token)
      Object.defineProperty(view.state.doc, 'toString', {
        value() { throw new Error('不应复制整个 CM 正文') },
      })
      expect(replaceInView(view, '无匹配', 'bad')).toBe(false)
      expect(replaceInView(view, token, 'ok')).toBe(true)
      expect(view.state.doc.sliceString(0)).toBe(prefix + 'ok\n' + token)
      expect(replaceInView(view, token, '')).toBe(true)
      expect(view.state.doc.sliceString(0)).toBe(prefix + 'ok\n')
    }
  }
})
