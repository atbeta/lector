import type { DocumentEditor } from './documentEditor.ts'
import { createEditorChrome } from './editorChrome.ts'
import type { InteractionScope } from './interactionLifecycle.ts'
import { createOutline } from './outline.ts'
import { bindReadingEvents } from './readingEvents.ts'
import { createReadingPositionController } from './readingPositionController.ts'
import { createSidebar } from './sidebar.ts'
import { setWindowDirty } from './windowTitle.ts'

/** 各视图可在构造时读取编辑器。首次打开之前接好通知，不把文件操作引入视图订阅。 */
export function mountEditorViews(editor: DocumentEditor, contentEl: HTMLElement, { own, signal }: InteractionScope) {
  const chrome = createEditorChrome({
    contentEl,
    getSession: editor.getSession,
    isLarge: editor.isLarge,
    getLargeInfo: editor.getLargeInfo,
    defocus: editor.defocus,
    getViewMode: editor.getViewMode,
    setViewMode: editor.setViewMode,
    sourcePlainText: editor.sourcePlainText,
  })
  own(chrome.dispose)
  chrome.init()

  const { outlineBtn } = chrome.elements
  const sidebar = createSidebar({
    signal,
    onToggle(open) {
      outlineBtn.classList.toggle('active', open)
      outlineBtn.setAttribute('aria-pressed', String(open))
    },
  })
  const outline = createOutline({
    sidebar, contentEl,
    getBlocks: () => editor.getSession().blocks,
    getBlockElement: editor.getBlockElement,
    isLargeDocument: editor.isLarge,
    isSourceDocument: editor.isSourceMode,
  })
  outline.readCollapsedPref()
  own(outline.reset)

  const positions = createReadingPositionController({
    getPath: () => editor.getSession().source?.path,
    getScroller: editor.activeScroller,
    onRestore: outline.updateActiveHeading,
  })
  own(positions.dispose)
  own(editor.subscribeView({
    onModeChange: chrome.applyModeUI,
    refreshOutline: outline.refresh,
    onDirty() {
      chrome.refreshSaveButton()
      chrome.scheduleRenderStatus()
      setWindowDirty(editor.getSession().dirty)
    },
    resetOutline: outline.reset,
    renderOutline() {
      if (sidebar.isOpen()) outline.renderOutline()
    },
    restoreReadingPosition: positions.restoreReadingPosition,
    scheduleRecordPosition: positions.scheduleRecordPosition,
    onStatus: chrome.renderStatus,
  }))

  function bindReading() {
    return bindReadingEvents({
      contentEl, sidebar, outline, positions,
      renderStatus: chrome.renderStatus,
      getScroller: editor.activeScroller,
    })
  }

  return { chrome, sidebar, outline, bindReading }
}
