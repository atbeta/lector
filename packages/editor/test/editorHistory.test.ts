import { expect, test } from 'bun:test'
import { history, historyField, undoDepth } from '@codemirror/commands'
import { EditorState, StateField } from '@codemirror/state'
import { parseBlocks } from '@lector/core'
import { createEditorHistory } from '../src/editorHistory.ts'
import type { SurfaceKind } from '../src/documentSurface.ts'

function fixture() {
  const block = parseBlocks('甲乙')[0]!
  const calls: string[] = []
  const handles = new Set<string>()
  function tryStep(name: string) {
    calls.push(name)
    return handles.has(name)
  }
  const surface = {
    kind: 'blocks' as SurfaceKind,
    saveText: () => block.raw,
    restoreWhole(text: string) { block.raw = text; return true },
    undoHistory: () => tryStep('surface.undo'),
    redoHistory: () => tryStep('surface.redo'),
  }
  const editor = createEditorHistory({
    surface: () => surface,
    operations: {
      undoBlockOp: () => tryStep('block.undo'),
      undoModeSwitch: () => tryStep('mode.undo'),
      redoFallback: () => tryStep('operation.redo'),
      pushModeSwitchUndo: text => calls.push('snapshot ' + text),
      clearUndo: () => calls.push('clear'),
      discardBlockOps: () => calls.push('discard'),
      setBlockRaw: (target, raw) => { target.raw = raw },
    },
    findBlock: id => id === block.id ? block : undefined,
    reveal: id => calls.push('reveal ' + id),
    onEmpty: direction => calls.push('empty ' + direction),
  })
  function detach() {
    const state = EditorState.create({ doc: '甲', extensions: [history()] })
      .update({ changes: { from: 1, insert: '乙' }, userEvent: 'input' }).state
    editor.edited(block.id)
    editor.remember(block.id, state)
    return state
  }
  return { editor, calls, block, surface, handles, detach }
}

test('全局撤销优先当前承载、结构操作、切档快照，命中即停', () => {
  const { editor, calls, handles } = fixture()
  for (const step of ['surface.undo', 'block.undo', 'mode.undo']) handles.add(step)
  expect(editor.undo()).toBe(true)
  expect(calls.splice(0)).toEqual(['surface.undo'])
  handles.delete('surface.undo')
  expect(editor.undo()).toBe(true)
  expect(calls.splice(0)).toEqual(['surface.undo', 'block.undo'])
  handles.delete('block.undo')
  expect(editor.undo()).toBe(true)
  expect(calls).toEqual(['surface.undo', 'block.undo', 'mode.undo'])
})

test('全局重做先重放结构或切档操作，承载有历史时不误报空栈', () => {
  const { editor, calls, handles } = fixture()
  handles.add('surface.redo')
  handles.add('operation.redo')
  expect(editor.redo()).toBe(true)
  expect(calls.splice(0)).toEqual(['operation.redo'])
  handles.delete('operation.redo')
  expect(editor.redo()).toBe(true)
  expect(calls.splice(0)).toEqual(['operation.redo', 'surface.redo'])
  handles.clear()
  expect(editor.redo()).toBe(false)
  expect(calls).toEqual(['operation.redo', 'surface.redo', 'empty redo'])
})

test('失焦块可以原地撤销和重做，重新挂载后只能由视图接管历史', () => {
  const { editor, block, calls, detach } = fixture()
  detach()
  expect(editor.undo()).toBe(true)
  expect(block.raw).toBe('甲')
  expect(editor.redo()).toBe(true)
  expect(block.raw).toBe('甲乙')
  expect(calls.filter(s => s.startsWith('reveal'))).toEqual(['reveal ' + block.id, 'reveal ' + block.id])
  expect(editor.take(block)?.doc.toString()).toBe('甲乙')
  expect(editor.undoFallback()).toBe(false)
  expect(block.raw).toBe('甲乙')
})

test('整篇承载不操作失焦块，回到块档时原文未变可接回', () => {
  const { editor, block, surface, detach } = fixture()
  const state = detach()
  for (const kind of ['source', 'large'] as const) {
    surface.kind = kind
    expect(editor.undo()).toBe(false)
    expect(block.raw).toBe('甲乙')
  }
  surface.kind = 'blocks'
  expect(editor.take(block)?.field(historyField)).toBe(state.field(historyField))
})

test('交接时释放旧挂载的扩展，保留不可变正文、选区和可操作的历史', () => {
  const { editor, block } = fixture()
  const extension = StateField.define({ create: () => '旧视图', update: value => value })
  const state = EditorState.create({ doc: '甲', extensions: [history(), extension] })
    .update({ changes: { from: 1, insert: '乙' }, selection: { anchor: 2, head: 1 } }).state
  editor.remember(block.id, state)
  const saved = editor.take(block)!
  expect(saved.field(extension, false)).toBeUndefined()
  expect(saved.doc).toBe(state.doc)
  expect(saved.selection.eq(state.selection)).toBe(true)
  expect(undoDepth(saved)).toBe(1)
  expect(editor.take(block)).toBeUndefined()
})

test('块原文被外部替换后旧历史永久失效，即便随后改回相同文字', () => {
  const { editor, block, detach } = fixture()
  detach()
  block.raw = '替换'
  expect(editor.undo()).toBe(false)
  expect(block.raw).toBe('替换')
  block.raw = '甲乙'
  expect(editor.take(block)).toBeUndefined()
})

test('块表重建清理移除的块，换文件清空所有历史和切档基线', () => {
  const { editor, block, calls, detach } = fixture()
  detach()
  editor.retainBlocks(new Set())
  expect(editor.take(block)).toBeUndefined()
  detach()
  editor.beginMode('旧文档')
  editor.reset()
  editor.captureMode().commit()
  expect(calls).toEqual(['discard', 'clear', 'discard'])
  expect(editor.take(block)).toBeUndefined()
})

test('切档只为有改动的阶段记录进入时的原文', () => {
  const { editor, block, calls, surface } = fixture()
  surface.kind = 'source'
  editor.beginMode(block.raw)
  editor.captureMode().commit()
  block.raw = '丙'
  const snapshot = editor.captureMode()
  expect(snapshot.text).toBe('丙')
  snapshot.commit()
  editor.captureMode().commit()
  block.raw = '丁'
  editor.captureMode().commit()
  expect(calls).toEqual(['snapshot 甲乙', 'snapshot 丙'])
})

test('放弃挂载不提交快照，成功后按旧承载保存原文并清理块操作', () => {
  const { editor, block, calls, surface } = fixture()
  editor.beginMode('初始')
  const failed = editor.captureMode()
  expect(failed.text).toBe('甲乙')
  expect(calls).toEqual([])
  const retry = editor.captureMode()
  block.raw = '下一阶段'
  surface.kind = 'source'
  retry.commit()
  editor.captureMode().commit()
  expect(calls).toEqual(['snapshot 初始', 'discard', 'snapshot 甲乙'])
})

test('回放更新切档基线，失败的回放保留原基线', () => {
  const { editor, block, calls, surface } = fixture()
  surface.kind = 'source'
  editor.beginMode(block.raw)
  editor.restoreMode('恢复')
  editor.captureMode().commit()
  expect(calls).toEqual([])
  surface.restoreWhole = () => false
  editor.restoreMode('失败')
  block.raw = '重新编辑'
  editor.captureMode().commit()
  expect(calls).toEqual(['snapshot 恢复'])
})
