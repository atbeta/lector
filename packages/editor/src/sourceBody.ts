import { Annotation, Transaction } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import type { SourceSaveState } from './sourceSaveState.ts'
import { toCmText } from './sourceText.ts'

/** 草稿与切档快照可能自带混合行尾。原文只跟随这笔事务，失败或切档后不会串到后续输入。 */
const sourceSnapshot = Annotation.define<string>()

export function replaceSourceBody(view: EditorView, raw: string) {
  view.dispatch({
    changes: { from: 0, to: view.state.doc.length, insert: toCmText(raw) },
    // 此次恢复已经在执行外层撤销，不能再向 CM 历史添加一次整篇替换。
    annotations: [sourceSnapshot.of(raw), Transaction.addToHistory.of(false)],
  })
}

/** 同一次视图更新可能包含多笔事务。先恢复快照的行尾，再按顺序应用其后的增量。 */
export function syncSourceBody(save: SourceSaveState, transactions: readonly Transaction[]) {
  for (const tr of transactions) {
    if (!tr.docChanged) continue
    const raw = tr.annotation(sourceSnapshot)
    if (raw === undefined) save.edit(tr.newDoc, tr.changes.desc)
    else save.restore(tr.newDoc, raw)
  }
}
