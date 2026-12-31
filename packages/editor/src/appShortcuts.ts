import type { DocumentEditor } from './documentEditor.ts'
import { resolveShortcut, type ShortcutAction } from './shortcutDispatch.ts'

function isTextField(el: Element | null): boolean {
  if (!(el instanceof HTMLElement)) return false
  if (el.isContentEditable || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) return true
  return el instanceof HTMLInputElement &&
    !['button', 'checkbox', 'color', 'file', 'image', 'radio', 'range', 'reset', 'submit'].includes(el.type)
}

/** 只按当前焦点让位。侧栏拿到焦点时，即使块编辑器还挂着，也要接管文档撤销。 */
export function createShortcutHandler(
  editor: Pick<DocumentEditor, 'getSession'>, run: (action: ShortcutAction) => boolean,
) {
  return (event: KeyboardEvent) => {
    const active = document.activeElement
    const inEditor = !!active?.closest('.cm-editor')
    const session = editor.getSession()
    const action = resolveShortcut({
      mod: event.metaKey || event.ctrlKey,
      shift: event.shiftKey,
      key: event.key,
      composing: event.isComposing || event.keyCode === 229,
      defaultPrevented: event.defaultPrevented,
      focusedBlock: session.focusedId !== null,
      editorMounted: inEditor,
      focusInTextField: !inEditor && isTextField(active),
      hasSource: session.source !== null,
    })
    if (!action) return
    if (action.kind === 'undo-block' || action.kind === 'redo-block') {
      // 历史见底时把按键留给系统。
      if (run(action)) {
        event.preventDefault()
        event.stopPropagation()
      }
      return
    }
    event.preventDefault()
    run(action)
  }
}
