import type { BlockView } from '@lector/core'
import { undo, redo, undoDepth, redoDepth } from '@codemirror/commands'
import type { BlockOperations } from './blockOperations.ts'
import { createBlockCaret, type BlockNavigation, type CaretIntent } from './caretNavigation.ts'
import { mountEditor, type CmHandle } from './cm.ts'
import type { EditorHistory } from './editorHistory.ts'
import { showSvgInLightbox } from './lightbox.ts'
import { mermaidLanguage } from './mermaidLanguage.ts'
import { createMermaidLivePanel, type MermaidLivePanel } from './mermaidLive.ts'
import { closeSelectionBubble, openSelectionBubble } from './selectionBubble.ts'
import { getSettings } from './settings.ts'

export interface BlockEditorHost {
  operations: Pick<BlockOperations, 'splitBlock' | 'mergeBlock'>
  history: Pick<EditorHistory, 'edited' | 'remember' | 'take' | 'forget' | 'undoFallback' | 'redoFallback'>
  syncBlockText(block: BlockView, text: string): void
}

/** 一次挂载独占自己的 CM、光标任务、浮条和实时预览。由调用方登记后再聚焦。 */
export function mountBlockEditor(
  el: HTMLElement, host: HTMLElement, block: BlockView,
  { operations, history, syncBlockText }: BlockEditorHost,
  navigation: BlockNavigation,
) {
  const caret = createBlockCaret(navigation)
  const { autoCharacterPairs, showWhitespace, codeLineNumbers } = getSettings()
  const mermaid = block.kind === 'code' && /^\s*```\s*mermaid\b/.test(block.raw)
  let panel: MermaidLivePanel | undefined
  const initialState = history.take(block)
  let cm: CmHandle | undefined
  try {
    cm = mountEditor(host, block.raw, text => {
      caret.cancel()
      history.edited(block.id)
      syncBlockText(block, text)
      panel?.update(text)
    }, {
      autoCharacterPairs, showWhitespace,
      lineNumbers: block.kind === 'code' && codeLineNumbers,
      pasteHtmlAsMarkdown: block.kind !== 'code',
      ...(mermaid ? { language: mermaidLanguage } : {}),
      ...(initialState ? { initialState } : {}),
      onUndoFallback: history.undoFallback,
      onRedoFallback: history.redoFallback,
      structuralKeymap: {
        Enter: view => operations.splitBlock(block, view),
        Backspace: view => operations.mergeBlock(block, view),
        ...caret.keymap,
      },
      onSelectionChange(selection) {
        if (!cm) return
        if (selection) openSelectionBubble(selection, cm.view)
        else closeSelectionBubble(cm.view)
      },
    })
    if (mermaid) {
      panel = createMermaidLivePanel(block.raw, svg => showSvgInLightbox(svg, 'mermaid'))
      el.appendChild(panel.el)
    }
  } catch (error) {
    // 挂载中途失败时归还已取出的历史，下一轮重画仍能接回。
    if (initialState) history.remember(block.id, initialState)
    panel?.destroy()
    cm?.destroy()
    throw error
  }
  const { view, destroy: destroyEditor } = cm

  function destroy(keepHistory: boolean): void {
    caret.cancel()
    closeSelectionBubble(view)
    try {
      if (keepHistory) history.remember(block.id, view.state)
      else history.forget(block.id)
      panel?.destroy()
    } finally {
      destroyEditor()
    }
  }

  return {
    block, view, destroy,
    focusOnMount: (intent?: CaretIntent) => caret.focusOnMount(view, intent),
    focus: (intent: CaretIntent) => caret.focus(view, intent),
    closeBubble: () => closeSelectionBubble(view),
    refreshDiagram: () => panel?.refresh(),
    undoHistory: () => undoDepth(view.state) > 0 && undo(view),
    redoHistory: () => redoDepth(view.state) > 0 && redo(view),
  }
}
