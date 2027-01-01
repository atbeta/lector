import { createSidebarLayout, defaultSidebarOpen } from './sidebarLayout.ts'
import { mountSidebar } from './sidebarLifecycle.ts'
import { createSidebarPreferences } from './sidebarPreferences.ts'
import { bindSidebarResize } from './sidebarResize.ts'

export { SIDEBAR_W } from './sidebarPreferences.ts'
export type SidebarMode = 'docked' | 'hidden'

export interface Sidebar {
  readonly el: HTMLElement
  readonly body: HTMLElement
  isOpen(): boolean
  setOpen(open: boolean): void
  toggle(): void
  mode(): SidebarMode
  sync(): void
  refreshDefault(): void
  relabel(): void
  dispose(): void
}

/** 管理当前窗口确认过的宽度和开合状态。正文和大纲内容分别归编辑器与 outline 管理。 */
export function createSidebar(opts: { onToggle?: (open: boolean) => void; signal?: AbortSignal } = {}): Sidebar {
  const root = document.documentElement
  const layout = createSidebarLayout(root)
  const { el, body, grip } = layout
  const { signal, dispose, syncVisibility } = mountSidebar(root, el, opts.signal)
  const preferences = createSidebarPreferences()
  let width = preferences.readWidth()
  let preferred = preferences.readOpen()
  let open = preferred ?? defaultSidebarOpen(root, width)

  // 自动收起不写入偏好。窄窗里手动打开后，直到再次跨过阈值才重新让位。
  const compact = () => window.innerWidth < width + 600
  let wasCompact = compact()
  let autoCollapsed = wasCompact
  const isOpen = () => !signal.aborted && open && !autoCollapsed
  const cancelResize = bindSidebarResize({
    grip, signal, isOpen,
    getWidth: () => width,
    preview: layout.setWidth,
    commit(next) {
      layout.setWidth(next)
      if (width === next) return
      width = next
      preferences.saveWidth(width)
    },
  })

  function apply(before?: boolean): void {
    const visible = isOpen()
    if (!visible) cancelResize()
    layout.setDocked(visible)
    syncVisibility(visible)
    if (before !== visible) opts.onToggle?.(visible)
  }

  function sync(): void {
    if (signal.aborted) return
    const before = isOpen()
    const next = compact()
    if (wasCompact !== next) autoCollapsed = next
    wasCompact = next
    apply(before)
  }

  function changeOpen(next: boolean, source: 'user' | 'settings'): void {
    if (signal.aborted) return
    const before = isOpen()
    open = next
    if (source === 'user') {
      autoCollapsed = false
      if (preferred !== next) preferences.saveOpen(next)
      preferred = next
    }
    apply(before)
  }

  if (!signal.aborted) {
    el.hidden = !isOpen()
    layout.setWidth(width)
    apply()
  }

  return {
    el, body, isOpen, sync, dispose,
    setOpen: next => changeOpen(next, 'user'),
    toggle: () => changeOpen(!isOpen(), 'user'),
    mode: () => isOpen() ? 'docked' : 'hidden',
    refreshDefault() {
      // 异步读取设置后再按实际正文列宽校正一次，不覆盖等待期间的手动操作。
      if (!signal.aborted && preferred === null) changeOpen(defaultSidebarOpen(root, width), 'settings')
    },
    relabel() {
      if (!signal.aborted) layout.relabel()
    },
  }
}
