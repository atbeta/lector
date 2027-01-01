import type { EditorState } from '@codemirror/state'
import type { CmHandle } from './cm.ts'
import { detachHistory } from './cmHistory.ts'
import type { FindMatch } from './findMatch.ts'
import { replaceSourceBody, syncSourceBody } from './sourceBody.ts'
import { createSourceSaveState, type SourceSaveState } from './sourceSaveState.ts'
import { mountWholeEditor } from './wholeEditor.ts'

interface SourceDocumentDeps {
  contentEl: HTMLElement
  onDocChanged(): void
  onScroll(): void
  /** CM 历史见底后交给块级操作与切档快照。 */
  onUndoFallback(): boolean
  onRedoFallback(): boolean
}

interface MountedSource {
  editor: CmHandle
  save: SourceSaveState
  /** 离开源码档时据此判断能否沿用原块表。保存回执不会移动这条基线。 */
  initial: string
}

/** 源码档每次挂载拥有独立的编辑器与保存状态。只有同一文档的切档允许保留历史。 */
export function createSourceEditor({
  contentEl, onDocChanged, onScroll, onUndoFallback, onRedoFallback,
}: SourceDocumentDeps) {
  let mounted: MountedSource | undefined
  let savedState: EditorState | undefined

  function destroy(keepHistory: boolean) {
    const previous = mounted
    mounted = undefined
    if (!keepHistory) savedState = undefined
    else if (previous) savedState = detachHistory(previous.editor.view.state)
    previous?.editor.destroy()
  }

  function mount(text: string, diskText: string) {
    if (mounted) return
    const save = createSourceSaveState(text, diskText)
    const editor = mountWholeEditor({
      kind: 'source', contentEl, text, initialState: savedState, onScroll, onUndoFallback, onRedoFallback,
      onDocChanged(_, transactions) {
        // 通知会同步读取草稿或重开文档，先提交这次挂载的正文与判脏结果。
        syncSourceBody(save, transactions)
        onDocChanged()
      },
    })
    mounted = { editor, save, initial: text }
    try {
      editor.view.focus()
    } catch (error) {
      if (mounted?.editor === editor) {
        mounted = undefined
        editor.destroy()
      }
      throw error
    }
    if (mounted?.editor === editor) savedState = undefined
  }

  return {
    mount, destroy,
    mountedText: () => mounted?.initial ?? '',
    text: () => mounted?.editor.view.state.doc.toString() ?? '',
    isActive: () => !!mounted,
    getView: () => mounted?.editor.view ?? null,
    isDirty: () => mounted?.save.isDirty() ?? false,
    editedText: () => mounted?.save.editedText(mounted.editor.view.state.doc) ?? '',
    saveText: () => mounted?.save.saveText(mounted.editor.view.state.doc) ?? '',
    markSaved(saved: string, sameRevision = false) {
      mounted?.save.markSaved(mounted.editor.view.state.doc, saved, sameRevision)
    },
    replaceAll(raw: string) {
      if (mounted) replaceSourceBody(mounted.editor.view, raw)
    },
    revealFind: (hits: FindMatch[], current: number, scroll?: boolean) =>
      mounted?.editor.applyFind(hits, current, scroll),
    clearFind: () => mounted?.editor.clearFind(),
  }
}
