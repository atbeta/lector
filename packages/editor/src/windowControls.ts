import type { bindWindowControls, onMaximizeHover } from '@lector/shell-web'
import { windowGlyph } from './icons.ts'
import { t } from './i18n.ts'
import type { createInteractionLifetime } from './interactionLifecycle.ts'

interface WindowBridge {
  bindWindowControls: typeof bindWindowControls
  onMaximizeHover: typeof onMaximizeHover
}

export function mountWindowsButtons(
  host: HTMLElement, preview: boolean, bridge: WindowBridge, lifetime: ReturnType<typeof createInteractionLifetime>,
) {
  const { signal } = lifetime
  let maximized = false
  // 壳模块异步就绪后就地替换动作，点击时再读，不能提前解构。
  const handlers = {
    onMinimize() {},
    onToggleMaximize() {},
    onClose() {},
    onMaximizedChange(next: boolean) {
      if (signal.aborted) return
      maximized = next
      labelMaximize()
    },
  }

  function button(action: () => void): HTMLButtonElement {
    const el = document.createElement('button')
    el.type = 'button'
    el.className = 'win-btn'
    if (preview) {
      el.disabled = true
      el.tabIndex = -1
    } else {
      el.addEventListener('click', event => {
        event.stopPropagation()
        action()
      }, { signal })
    }
    return el
  }

  const min = button(() => handlers.onMinimize())
  const max = button(() => handlers.onToggleMaximize())
  const close = button(() => handlers.onClose())
  close.classList.add('close')

  function label(el: HTMLButtonElement, glyph: string, text: string): void {
    el.innerHTML = windowGlyph(glyph)
    el.setAttribute('aria-label', text)
    el.title = preview ? t('winPreviewUnavailable', { label: text }) : text
  }

  function labelMaximize(): void {
    label(max, maximized ? 'restore' : 'maximize', maximized ? t('winRestore') : t('winMaximize'))
  }

  function relabel(): void {
    if (signal.aborted) return
    label(min, 'minimize', t('winMinimize'))
    labelMaximize()
    label(close, 'close', t('winClose'))
  }

  relabel()
  host.replaceChildren(min, max, close)
  lifetime.own(() => {
    min.remove()
    max.remove()
    close.remove()
  })
  if (preview) return relabel

  lifetime.own(bridge.bindWindowControls(handlers))
  // Win11 的 Snap 覆盖层接管鼠标，悬停反馈由原生事件补回。
  lifetime.subscribe(bridge.onMaximizeHover, hovering => max.classList.toggle('snap-hover', hovering))

  document.getElementById('titlebar')?.addEventListener('dblclick', event => {
    if (event.defaultPrevented || event.button !== 0) return
    if (event.target instanceof Element && event.target.closest('button, input, a, [role="button"]')) return
    handlers.onToggleMaximize()
  }, { signal })
  return relabel
}
