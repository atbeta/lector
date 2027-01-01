import { createZoomControls, type ZoomLabels } from './zoomControls.ts'
import { bindZoomGestures } from './zoomGestures.ts'
import { mountZoomImage, mountZoomSvg } from './zoomMedia.ts'
import { createZoomViewport } from './zoomViewport.ts'

export { clampZoom, fitScale, VIEWPORT_FILL, ZOOM_MAX, ZOOM_MIN, ZOOM_STEP } from './zoomMath.ts'
export { svgNaturalSizeFromSource } from './zoomMedia.ts'

export interface ZoomViewOptions {
  onBackgroundClick(): void
  labels: ZoomLabels
}

export interface ZoomView {
  readonly root: HTMLElement
  relabel(labels: ZoomLabels): void
  show(src: string, alt: string): void
  showSvg(markup: string, label: string): void
  reset(): void
  clear(): void
  dispose(): void
  zoomBy(steps: number): void
  zoomed(): boolean
}

/** 灯箱可反复开关。控件随灯箱存在，加载、测量和手势只属于本次显示。 */
export function createZoomView(opts: ZoomViewOptions): ZoomView {
  const root = document.createElement('div')
  root.className = 'lb-canvas'

  const pad = document.createElement('div')
  pad.className = 'lb-pad'

  const media = document.createElement('div')
  media.className = 'lb-media'
  pad.append(media)
  root.append(pad)

  const controls = createZoomControls(root)
  controls.relabel(opts.labels)
  controls.display(1)
  type Viewport = ReturnType<typeof createZoomViewport>
  let active: { controller: AbortController; viewport: Viewport } | undefined
  let disposed = false

  function clear(): void {
    active?.controller.abort()
    active = undefined
    media.replaceChildren()
    media.classList.add('lb-media--auto')
    media.style.width = ''
    media.style.height = ''
    root.scrollLeft = 0
    root.scrollTop = 0
    controls.display(1)
  }

  function showMedia(mount: (view: Viewport, signal: AbortSignal) => void): void {
    if (disposed) return
    clear()
    const controller = new AbortController()
    const { signal } = controller
    const viewport = createZoomViewport(root, media, controls.display, signal)
    active = { controller, viewport }
    controls.bind(viewport.zoomBy, viewport.reset, signal)
    bindZoomGestures(root, media, viewport.zoomBy, opts.onBackgroundClick, signal)
    mount(viewport, signal)
  }

  return {
    root,
    relabel(labels) {
      if (!disposed) controls.relabel(labels)
    },
    show(src, alt) {
      showMedia((view, signal) => mountZoomImage(media, src, alt, signal, view.setSize))
    },
    showSvg(markup, label) {
      showMedia(view => {
        const size = mountZoomSvg(media, markup, label)
        if (size) view.setSize(size)
      })
    },
    reset: () => active?.viewport.reset(),
    zoomBy: steps => active?.viewport.zoomBy(steps),
    zoomed: () => active?.viewport.zoomed() ?? false,
    clear,
    dispose() {
      if (disposed) return
      disposed = true
      clear()
      root.remove()
    },
  }
}
