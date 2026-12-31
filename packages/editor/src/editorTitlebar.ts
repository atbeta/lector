import { bindTitlebar } from '@lector/shell-web'
import type { DocumentEditor } from './documentEditor.ts'
import { iconSvg } from './icons.ts'
import { t, viewLabel } from './i18n.ts'
import { baseName } from './paths.ts'
import { VIEW_MODES, type ViewMode } from './viewMode.ts'
import { setWindowDocName } from './windowTitle.ts'

type TitlebarHost = Pick<DocumentEditor, 'getSession' | 'getViewMode' | 'setViewMode'>
const VIEW_ICON: Record<ViewMode, string> = { read: 'book', edit: 'pencil', source: 'code' }

function label(el: HTMLElement, text: string) {
  el.setAttribute('aria-label', text)
  el.dataset.tip = text
}

export function createEditorTitlebar(host: TitlebarHost, signal: AbortSignal) {
  const fileNameEl = document.getElementById('file-name')!
  const dirtyDot = document.getElementById('dirty-dot')!
  const modeSwitch = document.getElementById('mode-switch')!
  const openBtn = document.getElementById('open-btn')!
  const saveBtn = document.getElementById('save-btn') as HTMLButtonElement
  const fileMoreBtn = document.getElementById('file-more-btn') as HTMLButtonElement
  const appearanceBtn = document.getElementById('appearance-btn')!
  const settingsBtn = document.getElementById('settings-btn')!
  const outlineBtn = document.getElementById('outline-btn')!
  const buttons = [
    [openBtn, 'folder', 'openAria'], [saveBtn, 'save', 'saveAria'], [outlineBtn, 'outline', 'outlineAria'],
    [appearanceBtn, 'palette', 'themeAria'], [settingsBtn, 'settings', 'settingsAria'],
    [fileMoreBtn, 'moreHorizontal', 'moreActions'],
  ] as const
  const modes = new Map<ViewMode, HTMLButtonElement>()

  /** 控件只建一次。切语言时原地换标签，键盘焦点和拖拽绑定都保留。 */
  function init() {
    if (modes.size || signal.aborted) return
    for (const [button, icon] of buttons) button.innerHTML = iconSvg(icon, 16)
    modeSwitch.replaceChildren()
    modeSwitch.setAttribute('role', 'radiogroup')
    for (const mode of VIEW_MODES) {
      const button = document.createElement('button')
      button.type = 'button'
      button.className = 'mode-opt'
      button.dataset.mode = mode
      button.setAttribute('role', 'radio')
      const icon = document.createElement('span')
      icon.className = 'mode-opt-icon'
      icon.innerHTML = iconSvg(VIEW_ICON[mode], 15)
      const name = document.createElement('span')
      name.className = 'mode-opt-label'
      name.setAttribute('aria-hidden', 'true')
      button.append(icon, name)
      button.addEventListener('click', () => void host.setViewMode(mode), { signal })
      modes.set(mode, button)
      modeSwitch.append(button)
    }
    const bar = document.getElementById('titlebar')
    if (bar) bindTitlebar(bar, signal)
  }

  function relabel() {
    for (const [button, , key] of buttons) label(button, t(key))
    dirtyDot.dataset.tip = t('dirtyTitle')
    modeSwitch.setAttribute('aria-label', t('modeAria'))
    for (const [mode, button] of modes) {
      label(button, viewLabel(mode))
      button.querySelector('.mode-opt-label')!.textContent = viewLabel(mode)
    }
  }

  function refreshSaveButton() {
    const { dirty } = host.getSession()
    saveBtn.disabled = !dirty
    saveBtn.dataset.tip = dirty ? t('saveAria') : t('saveNothing')
  }

  function applyModeUI() {
    const current = host.getViewMode()
    document.documentElement.dataset.mode = current
    for (const [mode, button] of modes) {
      const on = current === mode
      button.classList.toggle('active', on)
      button.setAttribute('aria-checked', String(on))
      button.tabIndex = on ? 0 : -1
    }
    refreshSaveButton()
  }

  function setDocumentTitle(path: string) {
    const name = baseName(path)
    const dot = name.lastIndexOf('.')
    if (dot > 0 && dot < name.length - 1) {
      const suffix = document.createElement('span')
      suffix.className = 'titlebar-ext'
      suffix.textContent = name.slice(dot)
      fileNameEl.replaceChildren(name.slice(0, dot), suffix)
    } else fileNameEl.textContent = name
    fileNameEl.dataset.untitled = 'false'
    setWindowDocName(name)
  }

  return {
    elements: { fileNameEl, openBtn, saveBtn, fileMoreBtn, appearanceBtn, settingsBtn, outlineBtn },
    init, relabel, refreshSaveButton, applyModeUI, setDocumentTitle,
  }
}
