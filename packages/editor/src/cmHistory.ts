import { historyField, isolateHistory } from '@codemirror/commands'
import { EditorState, type Extension } from '@codemirror/state'
import { toCmText } from './sourceText.ts'

/**
 * 原文还和这份状态一致，才把撤销栈装回去。外面改过 raw 就丢掉。
 *
 * 按 CM 的切行口径比（toCmText）：磁盘原文的 CRLF / 混合换行在装载时
 * 已被规整，直接比字符串会让混合换行文件永远接不回历史。
 */
export function reusableHistory(saved: EditorState | undefined, raw: string): EditorState | undefined {
  if (!saved || !saved.doc.eq(toCmText(raw))) return undefined
  return saved
}

/** 只接回正文、选区和历史字段。查找标记、语言、快捷键和更新监听都来自本次挂载。 */
export function remountState(saved: EditorState | undefined, doc: string, extensions: Extension): EditorState {
  const current = reusableHistory(saved, doc)
  const history = current?.field(historyField, false)
  if (!current || !history) return EditorState.create({ doc, extensions })

  // 直接复用不可变字段，避免把全文和整个撤销栈序列化一遍。不要让初始化闭包持有旧状态。
  const state = EditorState.create({
    doc: current.doc,
    selection: current.selection,
    extensions: [historyField.init(() => history), extensions],
  })
  // 即使两次输入相邻且只隔了几毫秒，切档后的第一笔也要能单独撤销。
  return state.update({ annotations: isolateHistory.of('after'), filter: false }).state
}
