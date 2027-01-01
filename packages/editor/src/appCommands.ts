import { closeWindow } from '@lector/shell-web'
import { openAppearancePop } from './appearancePop.ts'
import type { DocumentEditor } from './documentEditor.ts'
import type { EditorChrome } from './editorChrome.ts'
import type { FileController } from './fileController.ts'
import type { createOutline } from './outline.ts'
import { resetFontSize, resetUiZoom, stepFontSize, stepUiZoom } from './settings.ts'
import { openSettingsModal } from './settingsModal.ts'
import { openShortcutsPanel } from './shortcutsPanel.ts'
import type { ShortcutAction } from './shortcutDispatch.ts'
import { VIEW_MODES, nextViewMode } from './viewMode.ts'

export interface AppCommandHost {
  editor: Pick<DocumentEditor,
    'getViewMode' | 'setViewMode' | 'getSession' | 'getCmView' | 'defocus' | 'openFind' | 'operations' | 'undo' | 'redo'>
  files: Pick<FileController,
    'openFromShellOrDialog' | 'persistToDisk' | 'saveAsFlow' | 'newDocument' | 'closeFile' | 'reloadFromDisk' |
    'openDefaultApp' | 'revealCurrent'>
  chrome: Pick<EditorChrome, 'elements' | 'runExportPdf'>
  outline: Pick<ReturnType<typeof createOutline>, 'toggleOutline'>
  insertImageAtCaret(current: () => boolean): void
}

type AppAction = ShortcutAction | { kind: 'theme' | 'export-pdf' | 'open-default' | 'reveal' | 'insert-image' }

/** 壳协议只在这里翻译，未知动作不转发。 */
export function nativeMenuAction(name: string): AppAction | null {
  switch (name) {
    case 'new': return { kind: 'new-document' }
    case 'outline': return { kind: 'toggle-outline' }
    case 'settings': return { kind: 'open-settings' }
    case 'ui-zoom-in': return { kind: 'ui-zoom', dir: 1 }
    case 'ui-zoom-out': return { kind: 'ui-zoom', dir: -1 }
    case 'ui-zoom-reset': return { kind: 'ui-zoom', dir: 0 }
    case 'font-size-in': return { kind: 'font-size', dir: 1 }
    case 'font-size-out': return { kind: 'font-size', dir: -1 }
    case 'font-size-reset': return { kind: 'font-size', dir: 0 }
    case 'open': case 'save': case 'save-as': case 'reload': case 'find': case 'theme':
    case 'export-pdf': case 'open-default': case 'reveal': case 'insert-image':
      return { kind: name }
    default: return null
  }
}

/** 顶栏、状态行、快捷键和原生菜单直接调用同一命令，避免依赖按钮的禁用状态。 */
export function createAppCommands(
  { editor, files, chrome, outline, insertImageAtCaret }: AppCommandHost, signal: AbortSignal,
) {
  function insertAfterFocus() {
    const { focusedId, sessionId } = editor.getSession()
    const view = editor.getCmView()
    if (!focusedId || !view) return
    // 等 CM 处理完本次按键再替换编辑器。切档、失焦、重开和解绑都使原目标失效。
    const cancel = () => window.clearTimeout(timer)
    const timer = window.setTimeout(() => {
      signal.removeEventListener('abort', cancel)
      const session = editor.getSession()
      if (session.sessionId !== sessionId || session.focusedId !== focusedId || editor.getCmView() !== view) return
      if (editor.getViewMode() === 'edit' && !view.composing) editor.operations.insertParagraphAfter(focusedId)
    }, 0)
    signal.addEventListener('abort', cancel, { once: true })
  }

  function insertImage() {
    const mode = editor.getViewMode()
    if (mode === 'read' || !editor.getSession().source) return
    // 选择器和多选批次的文档身份由图片写回层固定，这里只管入口是否还有效。
    insertImageAtCaret(() => !signal.aborted && editor.getViewMode() === mode)
  }

  return (action: AppAction): boolean => {
    if (signal.aborted) return false
    switch (action.kind) {
      case 'undo-block': return editor.undo()
      case 'redo-block': return editor.redo()
      case 'leave-edit': editor.defocus(); break
      case 'save': void files.persistToDisk(); break
      case 'save-as': void files.saveAsFlow(); break
      case 'new-document': void files.newDocument(); break
      case 'open': void files.openFromShellOrDialog(); break
      case 'reload': void files.reloadFromDisk(); break
      case 'close-file': void files.closeFile(); break
      case 'close-window': void closeWindow(); break
      case 'toggle-outline': outline.toggleOutline(); break
      case 'open-settings': openSettingsModal(); break
      case 'ui-zoom':
        if (action.dir === 0) resetUiZoom()
        else stepUiZoom(action.dir)
        break
      case 'font-size':
        if (action.dir === 0) resetFontSize()
        else stepFontSize(action.dir)
        break
      case 'find': editor.openFind(); break
      case 'insert-paragraph-after': insertAfterFocus(); break
      case 'shortcuts': openShortcutsPanel(); break
      case 'cycle-mode': void editor.setViewMode(nextViewMode(editor.getViewMode())); break
      case 'set-mode': void editor.setViewMode(VIEW_MODES[action.index]!); break
      case 'theme': openAppearancePop(chrome.elements.appearanceBtn, signal); break
      case 'export-pdf': void chrome.runExportPdf(); break
      case 'open-default': void files.openDefaultApp(); break
      case 'reveal': void files.revealCurrent(); break
      case 'insert-image': insertImage(); break
    }
    return true
  }
}
