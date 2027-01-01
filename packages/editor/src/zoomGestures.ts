import type { createZoomViewport } from './zoomViewport.ts'

interface Drag {
  id: number
  x: number
  y: number
  left: number
  top: number
  background: boolean
}

const CLICK_SLOP = 5

/** 只有同一指针在空白处按下、没有拖过并正常抬起才算关闭。 */
export function bindZoomGestures(
  root: HTMLElement, media: HTMLElement, zoomBy: ReturnType<typeof createZoomViewport>['zoomBy'],
  onBackgroundClick: () => void, signal: AbortSignal,
): void {
  let drag: Drag | null = null

  function cancel(): void {
    if (!drag) return
    const { id } = drag
    drag = null
    root.classList.remove('lb-grabbing')
    if (root.hasPointerCapture(id)) root.releasePointerCapture(id)
  }

  function outside(event: PointerEvent): boolean {
    const box = media.getBoundingClientRect()
    return event.clientX < box.left || event.clientX > box.right ||
      event.clientY < box.top || event.clientY > box.bottom
  }

  root.addEventListener('wheel', event => {
    if ((!event.ctrlKey && !event.metaKey) || !event.deltaY || event.defaultPrevented) return
    event.preventDefault()
    cancel()
    zoomBy(event.deltaY > 0 ? -1 : 1, event)
  }, { passive: false, signal })

  root.addEventListener('pointerdown', event => {
    if (drag || !event.isPrimary || event.button !== 0 || event.defaultPrevented) return
    if (event.target instanceof Element && event.target.closest('.lb-tools, button')) return
    root.setPointerCapture(event.pointerId)
    drag = {
      id: event.pointerId, x: event.clientX, y: event.clientY,
      left: root.scrollLeft, top: root.scrollTop, background: outside(event),
    }
    root.classList.add('lb-grabbing')
  }, { signal })

  root.addEventListener('pointermove', event => {
    if (!drag || drag.id !== event.pointerId) return
    const dx = event.clientX - drag.x
    const dy = event.clientY - drag.y
    // 拖远再回到原点仍是拖动，不能只比较抬起位置。
    if (Math.hypot(dx, dy) >= CLICK_SLOP) drag.background = false
    root.scrollLeft = drag.left - dx
    root.scrollTop = drag.top - dy
  }, { signal })

  root.addEventListener('pointerup', event => {
    if (!drag || drag.id !== event.pointerId) return
    const close = drag.background && Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < CLICK_SLOP &&
      outside(event)
    cancel()
    if (close) onBackgroundClick()
  }, { signal })

  function interrupt(event: PointerEvent): void {
    if (drag?.id === event.pointerId) cancel()
  }
  root.addEventListener('pointercancel', interrupt, { signal })
  root.addEventListener('lostpointercapture', interrupt, { signal })
  window.addEventListener('blur', cancel, { signal })
  signal.addEventListener('abort', cancel, { once: true })
}
