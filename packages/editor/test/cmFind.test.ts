import { describe, expect, test } from 'bun:test'
import { EditorState, Facet, type TransactionSpec } from '@codemirror/state'
import { undoDepth } from '@codemirror/commands'
import { editorExtensions } from '../src/cmExtensions.ts'
import type { EditorView } from '@codemirror/view'
import { applyFindHits, clearFindHits, findHitField } from '../src/cmFind.ts'
import type { EditorialConfig } from '../src/cmConfig.ts'

/** 直接走生产装配。手工按 wholeDocument 选择字段会绕过本来要检查的条件。 */
function make(options: Partial<EditorialConfig>): EditorState {
  const extensions = editorExtensions({
    showWhitespace: false,
    autoCharacterPairs: false,
    ...options,
  }, () => {}, () => {})
  return EditorState.create({ doc: 'a Markdown b\nMarkdown', extensions })
}

describe('CodeMirror 扩展装配', () => {
  test('源码档未开大文件闸门也有查找字段', () => {
    expect(make({ wholeDocument: true }).field(findHitField).size).toBe(0)
  })

  test('块档不注册整篇查找，变更通知和性能开关均不授予查找能力', () => {
    expect(make({}).field(findHitField, false)).toBeUndefined()
    expect(make({ largeDocument: true }).field(findHitField, false)).toBeUndefined()
    expect(make({ onDocChanged: () => {} }).field(findHitField, false)).toBeUndefined()
  })

  test('大文件档保留整篇查找能力', () => {
    expect(make({ wholeDocument: true, largeDocument: true }).field(findHitField).size).toBe(0)
  })

  test('覆盖语言后仍有独立的历史，下一次装配不沿用旧语言', () => {
    const marker = Facet.define<string>()
    const state = make({ language: marker.of('diagram'), showWhitespace: true, autoCharacterPairs: true })
    expect(state.facet(marker)).toEqual(['diagram'])
    expect(undoDepth(state.update({ changes: { from: 0, insert: 'x' } }).state)).toBe(1)
    expect(make({}).facet(marker)).toEqual([])
  })
})

test('整篇查找静默刷新只更新装饰，主动导航额外发出滚动效果，两者均保留选区和历史', () => {
  let state = make({ wholeDocument: true })
  const selection = state.selection
  const effectCounts: number[] = []
  const view = {
    dispatch(spec: TransactionSpec) {
      const tr = state.update(spec)
      effectCounts.push(tr.effects.length)
      state = tr.state
    },
  } as EditorView
  const hits = [{ start: 2, end: 10 }, { start: 13, end: 21 }]
  applyFindHits(view, hits, 1, false)
  expect(state.field(findHitField).size).toBe(2)
  applyFindHits(view, hits, 0)
  expect(state.field(findHitField).size).toBe(2)
  clearFindHits(view)
  expect(state.field(findHitField).size).toBe(0)
  expect(effectCounts).toEqual([1, 2, 1])
  expect(state.selection.eq(selection)).toBe(true)
  expect(undoDepth(state)).toBe(0)
})
