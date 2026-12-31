import { onMenu } from '@lector/shell-web'
import { createAppCommands, nativeMenuAction, type AppCommandHost } from './appCommands.ts'
import { createShortcutHandler } from './appShortcuts.ts'
import { hideContextMenu } from './contextMenu.ts'
import { createDocumentClickHandler } from './documentClick.ts'
import type { DocumentEditor } from './documentEditor.ts'
import type { DocumentMenus } from './documentMenus.ts'
import type { EditorChrome } from './editorChrome.ts'
import { createBindingGroup } from './interactionLifecycle.ts'
import { onUiZoomApplied } from './settings.ts'

export { bindReadingEvents } from './readingEvents.ts'

interface AppBindingsDeps extends AppCommandHost {
  editor: AppCommandHost['editor'] & Pick<DocumentEditor, 'focusBlock'>
  chrome: AppCommandHost['chrome'] & Pick<EditorChrome, 'renderStatus' | 'setStatusActions'>
  menus: DocumentMenus
  onMenu?: typeof onMenu
}

const startBinding = createBindingGroup()

/** 同一个窗口的按钮、键盘、右键和壳菜单共用命令及释放时机。 */
export function bindAppEvents(deps: AppBindingsDeps): () => void {
  const { editor, chrome, menus } = deps
  const { contentEl, openBtn, saveBtn, outlineBtn, settingsBtn, appearanceBtn, fileMoreBtn } = chrome.elements
  const lifetime = startBinding(contentEl)
  const { signal } = lifetime
  const run = createAppCommands(deps, signal)
  contentEl.addEventListener('click', createDocumentClickHandler(editor, menus), { signal })
  window.addEventListener('keydown', createShortcutHandler(editor, run), { signal })
  document.addEventListener('contextmenu', menus.onContextMenu, { signal })
  window.addEventListener('lector:doc-changed', hideContextMenu, { signal })
  lifetime.own(hideContextMenu)

  openBtn.addEventListener('click', () => run({ kind: 'open' }), { signal })
  saveBtn.addEventListener('click', () => run({ kind: 'save' }), { signal })
  outlineBtn.addEventListener('click', () => run({ kind: 'toggle-outline' }), { signal })
  settingsBtn.addEventListener('click', () => run({ kind: 'open-settings' }), { signal })
  appearanceBtn.addEventListener('click', () => run({ kind: 'theme' }), { signal })
  fileMoreBtn.addEventListener('click', () => menus.openFileMenu(fileMoreBtn), { signal })

  // 触控板捏合也会上报 ctrl+wheel。灯箱已经接管的滚轮不再改变界面缩放。
  let lastZoom = -Infinity
  window.addEventListener('wheel', event => {
    if (!(event.ctrlKey || event.metaKey) || event.defaultPrevented || !event.deltaY) return
    event.preventDefault()
    const now = performance.now()
    if (now - lastZoom < 120) return
    lastZoom = now
    run({ kind: 'ui-zoom', dir: event.deltaY < 0 ? 1 : -1 })
  }, { passive: false, signal })

  lifetime.own(chrome.setStatusActions({
    onSaveNow: () => run({ kind: 'save' }),
    onBackToRead: () => run({ kind: 'set-mode', index: 0 }),
    onZoomReset: () => run({ kind: 'ui-zoom', dir: 0 }),
  }))
  lifetime.own(onUiZoomApplied(chrome.renderStatus))
  lifetime.subscribe(deps.onMenu ?? onMenu, name => {
    const action = nativeMenuAction(name)
    if (action) run(action)
  })
  return lifetime.dispose
}
