import { mountEditor, type CmHandle, type EditorialConfig } from './cm.ts'
import { h } from './domElement.ts'
import { closeSelectionBubble, openSelectionBubble } from './selectionBubble.ts'
import { getSettings } from './settings.ts'

type WholeEditorOptions = {
  contentEl: HTMLElement
  text: string
  onScroll(): void
  onDocChanged: NonNullable<EditorialConfig['onDocChanged']>
} & (
  | { kind: 'large' }
  | {
      kind: 'source'
      initialState?: EditorialConfig['initialState']
      onUndoFallback(): boolean
      onRedoFallback(): boolean
    }
)

/** 两种整篇编辑器共用挂载和清理。源码档允许接回历史，大文件档只打开性能开关。 */
export function mountWholeEditor(options: WholeEditorOptions): CmHandle {
  const { contentEl, text, onScroll, onDocChanged } = options
  const className = options.kind === 'source' ? 'source-doc' : 'large-doc'
  const host = h('div', className + '-host')
  const { autoCharacterPairs, showWhitespace } = getSettings()
  let cm: CmHandle | undefined
  let unbind: (() => void) | undefined
  let disposed = false

  function destroy() {
    if (disposed) return
    disposed = true
    unbind?.()
    if (cm) closeSelectionBubble(cm.view)
    try {
      cm?.destroy()
    } finally {
      host.remove()
      contentEl.classList.remove(className)
    }
  }

  try {
    contentEl.classList.add(className)
    contentEl.appendChild(host)
    cm = mountEditor(host, text, () => {}, {
      autoCharacterPairs,
      showWhitespace,
      pasteHtmlAsMarkdown: true,
      wholeDocument: true,
      ...(options.kind === 'large' ? { largeDocument: true } : {
        lineNumbers: true,
        ...(options.initialState ? { initialState: options.initialState } : {}),
        onUndoFallback: options.onUndoFallback,
        onRedoFallback: options.onRedoFallback,
      }),
      onDocChanged,
      onSelectionChange(selection) {
        if (!cm) return
        if (selection) openSelectionBubble(selection, cm.view)
        else closeSelectionBubble(cm.view)
      },
    })
    const scroller = cm.view.scrollDOM
    scroller.addEventListener('scroll', onScroll, { passive: true })
    unbind = () => scroller.removeEventListener('scroll', onScroll)
    return { ...cm, destroy }
  } catch (error) {
    destroy()
    throw error
  }
}
