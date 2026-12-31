import type { DocumentEditor } from './documentEditor.ts'
import { createEditorStatus } from './editorStatus.ts'
import { createEditorTitlebar } from './editorTitlebar.ts'
import { createPdfExport } from './pdfExport.ts'

type EditorChromeDeps = Pick<DocumentEditor,
  'getSession' | 'isLarge' | 'getLargeInfo' | 'defocus' | 'getViewMode' | 'setViewMode' | 'sourcePlainText'
> & { contentEl: HTMLElement }

/** 外框只协调顶栏和状态行。菜单与快捷键共用当前窗口的导出任务。 */
export function createEditorChrome(deps: EditorChromeDeps) {
  const controller = new AbortController()
  const { signal } = controller
  const titlebar = createEditorTitlebar(deps, signal)
  const status = createEditorStatus(deps, signal)

  function applyModeUI() {
    if (signal.aborted) return
    titlebar.applyModeUI()
    status.renderStatus()
  }

  function relabel() {
    if (signal.aborted) return
    titlebar.relabel()
    applyModeUI()
  }

  return {
    elements: { contentEl: deps.contentEl, ...titlebar.elements },
    init() {
      titlebar.init()
      relabel()
    },
    dispose: () => controller.abort(),
    relabel,
    applyModeUI,
    refreshSaveButton: titlebar.refreshSaveButton,
    setDocumentTitle: titlebar.setDocumentTitle,
    setDocPresent(present: boolean) {
      // 空态收起侧栏，但保留用户的开合偏好。
      document.documentElement.classList.toggle('no-doc', !present)
    },
    runExportPdf: createPdfExport(deps, signal),
    ...status,
  }
}

export type EditorChrome = ReturnType<typeof createEditorChrome>
