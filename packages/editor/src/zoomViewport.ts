import { anchorDelta, clampZoom, displaySize, ZOOM_STEP, type ZoomSize } from './zoomMath.ts'

interface Anchor {
  clientX: number
  clientY: number
}

/** 每次显示独占一个视口。平移交给原生滚动，未超出的轴由画布居中。 */
export function createZoomViewport(
  root: HTMLElement, media: HTMLElement, display: (zoom: number) => void, signal: AbortSignal,
) {
  let natural: ZoomSize | null = null
  let zoom = 1

  function layout(): void {
    if (!natural || !root.clientWidth || !root.clientHeight) return
    const size = displaySize(natural, { w: root.clientWidth, h: root.clientHeight }, zoom)
    media.classList.remove('lb-media--auto')
    media.style.width = `${size.w}px`
    media.style.height = `${size.h}px`
  }

  function setSize(size: ZoomSize): void {
    natural = size
    layout()
  }

  function reset(): void {
    zoom = 1
    layout()
    display(zoom)
    root.scrollLeft = 0
    root.scrollTop = 0
  }

  function zoomBy(steps: number, anchor?: Anchor): void {
    if (!Number.isFinite(steps)) return
    const next = clampZoom(zoom + steps * ZOOM_STEP)
    if (zoom === next) return
    const before = media.getBoundingClientRect()
    const box = root.getBoundingClientRect()
    // 滚轮以指针为锚，按钮和键盘以视口中心为锚。
    const x = anchor?.clientX ?? box.left + root.clientWidth / 2
    const y = anchor?.clientY ?? box.top + root.clientHeight / 2
    zoom = next
    display(zoom)
    layout()
    if (!natural) return
    const after = media.getBoundingClientRect()
    root.scrollLeft += anchorDelta(x, before.left, before.width, after.left, after.width)
    root.scrollTop += anchorDelta(y, before.top, before.height, after.top, after.height)
  }

  const observer = new ResizeObserver(() => {
    if (!signal.aborted) layout()
  })
  observer.observe(root)
  signal.addEventListener('abort', () => observer.disconnect(), { once: true })
  return { setSize, zoomBy, reset, zoomed: () => zoom !== 1 }
}
