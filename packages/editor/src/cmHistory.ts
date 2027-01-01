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

/** 切档期间只保留不可变正文、选区和双向历史，释放旧视图的监听、装饰和语言扩展。 */
export function detachHistory(state: EditorState, extensions: Extension = []): EditorState | undefined {
  const history = state.field(historyField, false)
  if (!history) return undefined
  return EditorState.create({
    doc: state.doc,
    selection: state.selection,
    extensions: [historyField.init(() => history), extensions],
  })
}

/** 只有正文匹配时才能把历史接到本次挂载的扩展上。 */
export function remountState(saved: EditorState | undefined, doc: string, extensions: Extension): EditorState {
  const current = reusableHistory(saved, doc)
  const state = current && detachHistory(current, extensions)
  if (!state) return EditorState.create({ doc, extensions })
  // 即使两次输入相邻且只隔了几毫秒，切档后的第一笔也要能单独撤销。
  return state.update({ annotations: isolateHistory.of('after'), filter: false }).state
}
