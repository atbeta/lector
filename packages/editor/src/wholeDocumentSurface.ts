import { undo as cmUndo, redo as cmRedo, undoDepth, redoDepth } from '@codemirror/commands'
import type { EditorView } from '@codemirror/view'
import type { DocumentSurface } from './documentSurface.ts'
import type { FindMatch } from './findMatch.ts'
import { captureTextSave } from './saveSnapshot.ts'
import { captureViewPaste, insertIntoView, replaceInView } from './surfaceText.ts'

interface WholeDocumentSurfaceDeps extends Pick<DocumentSurface,
  'text' | 'saveText' | 'isDirty' | 'markSaved' | 'restoreWhole'> {
  kind: 'source' | 'large'
  view(): EditorView | null
  revealFind(hits: FindMatch[], current: number, scroll?: boolean): void
  clearFind(): void
}

/** 源码档与大文件档共用整篇 CM 的文本操作和导航，由各自的承载提供写盘与恢复策略。 */
export function createWholeDocumentSurface(deps: WholeDocumentSurfaceDeps): DocumentSurface {
  return {
    kind: deps.kind,
    text: () => deps.text(),
    saveText: () => deps.saveText(),
    isDirty: () => deps.isDirty(),
    captureSave: (version) => captureTextSave(version, deps.saveText()),
    markSaved: (snapshot) => deps.markSaved(snapshot),
    wholeView: () => deps.view(),
    scroller: () => deps.view()?.scrollDOM ?? null,
    capturePaste: () => captureViewPaste(() => deps.view()),
    insertAtCaret: (md) => {
      const view = deps.view()
      if (view) insertIntoView(view, md, true)
    },
    replaceText: (find, replacement) => {
      const view = deps.view()
      return !!view && replaceInView(view, find, replacement)
    },
    findTarget: () => {
      const view = deps.view()
      if (!view) return null
      return {
        kind: 'source',
        getDoc: () => view.state.doc,
        reveal(hits, current, scroll) {
          if (deps.view() === view) deps.revealFind(hits, current, scroll)
        },
        clear() {
          if (deps.view() === view) deps.clearFind()
        },
      }
    },
    // CM 自己的历史还有就先走它；见底了才轮到块级操作 / 切档快照。
    undoHistory: () => {
      const view = deps.view()
      return !!view && undoDepth(view.state) > 0 && cmUndo(view)
    },
    redoHistory: () => {
      const view = deps.view()
      return !!view && redoDepth(view.state) > 0 && cmRedo(view)
    },
    restoreWhole: raw => !!deps.view() && deps.restoreWhole(raw),
  }
}
