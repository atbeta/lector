import { clampSidebarWidth, SIDEBAR_W } from './sidebarPreferences.ts'

interface ResizeHost {
  grip: HTMLElement
  signal: AbortSignal
  isOpen(): boolean
  getWidth(): number
  preview(width: number): void
  commit(width: number): void
}

const KEY_STEP = 16

/** 拖动期间只预览，所属指针正常抬起后才提交。中断时恢复最后确认的宽度。 */
export function bindSidebarResize({ grip, signal, isOpen, getWidth, preview, commit }: ResizeHost) {
  const classes = grip.ownerDocument.documentElement.classList
  let drag: { id: number; x: number; width: number } | undefined

  function release(): void {
    if (!drag) return
    const { id } = drag
    drag = undefined
    classes.remove('sidebar-resizing')
    if (grip.hasPointerCapture(id)) grip.releasePointerCapture(id)
  }

  function cancel(): void {
    if (!drag) return
    release()
    if (!signal.aborted) preview(getWidth())
  }

  grip.addEventListener('pointerdown', event => {
    if (!isOpen() || drag || !event.isPrimary || event.button !== 0 || event.defaultPrevented) return
    grip.setPointerCapture(event.pointerId)
    drag = { id: event.pointerId, x: event.clientX, width: getWidth() }
    classes.add('sidebar-resizing')
    event.preventDefault()
  }, { signal })

  grip.addEventListener('pointermove', event => {
    if (!drag || drag.id !== event.pointerId) return
    preview(clampSidebarWidth(drag.width + event.clientX - drag.x))
  }, { signal })

  grip.addEventListener('pointerup', event => {
    if (!drag || drag.id !== event.pointerId) return
    const width = clampSidebarWidth(drag.width + event.clientX - drag.x)
    release()
    commit(width)
  }, { signal })

  function interrupt(event: PointerEvent): void {
    if (event.pointerId === drag?.id) cancel()
  }

  grip.addEventListener('pointercancel', interrupt, { signal })
  grip.addEventListener('lostpointercapture', interrupt, { signal })
  window.addEventListener('blur', cancel, { signal })
  signal.addEventListener('abort', release, { once: true })

  grip.addEventListener('keydown', event => {
    if (!isOpen() || event.defaultPrevented) return
    const step = event.key === 'ArrowLeft' ? -KEY_STEP : event.key === 'ArrowRight' ? KEY_STEP : 0
    if (!step) return
    event.preventDefault()
    cancel()
    commit(clampSidebarWidth(getWidth() + step))
  }, { signal })

  grip.addEventListener('dblclick', event => {
    if (!isOpen() || event.button !== 0) return
    cancel()
    commit(SIDEBAR_W)
  }, { signal })

  return cancel
}
