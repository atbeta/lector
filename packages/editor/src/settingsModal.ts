import { trapDialogFocus } from './dialog.ts'
import { createInteractionLifetime } from './interactionLifecycle.ts'
import { createSettingsForm } from './settingsForm.ts'
import { buildSettingsPanel } from './settingsPanel.ts'

interface SettingsModal {
  dispose(): void
  onClose: (() => void) | undefined
}

let active: SettingsModal | null = null
let lastSection = 'reading'

export function closeSettingsModal() {
  const modal = active
  if (!modal) return
  active = null
  modal.dispose()
  modal.onClose?.()
}

/** 换语言只替换面板，沿用分区和关闭回调，调用方仍在等待同一次关闭。 */
export function reopenSettingsModal() {
  if (!active) return
  const { onClose, dispose } = active
  active = null
  dispose()
  mount(onClose)
}

export function openSettingsModal(onClose?: () => void) {
  if (active) return
  mount(onClose)
}

function mount(onClose?: () => void) {
  const lifetime = createInteractionLifetime()
  const { signal } = lifetime
  try {
    const form = createSettingsForm(lifetime)
    const panel = buildSettingsPanel(form, lastSection, closeSettingsModal)
    lifetime.own(() => {
      lastSection = panel.section()
      panel.backdrop.remove()
    })
    document.addEventListener('keydown', event => {
      if (event.isComposing || event.defaultPrevented) return
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        closeSettingsModal()
      } else if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'f') {
        event.preventDefault()
        event.stopPropagation()
        panel.search.focus()
      }
    }, { signal })
    window.addEventListener('pagehide', event => {
      if (!event.persisted) closeSettingsModal()
    }, { signal })
    document.body.appendChild(panel.backdrop)
    active = { dispose: lifetime.dispose, onClose }
    // 从正文用快捷键打开时，键盘输入不能继续写入下层编辑器。
    lifetime.own(trapDialogFocus(panel.card, panel.initialFocus))
    panel.initialFocus?.focus({ preventScroll: true })
  } catch (error) {
    lifetime.dispose()
    throw error
  }
}
