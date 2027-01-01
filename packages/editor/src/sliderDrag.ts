/**
 * 拖动中的指针，换算回按下时的 clientX。
 *
 * 界面缩放走原生 zoom，一改缩放，clientX 和按下时的轨道矩形就不再是同一套数：
 * 点在 110% 上，缩放生效后同一只鼠标被算成相邻那一档，于是两档来回切换，界面一直闪。
 * screenX 不跟 zoom 走。按下时记下倍率，之后只累加「屏幕位移 / 按下时的倍率」。
 */
export function sliderDragX(
  origin: { clientX: number; screenX: number; zoom: number },
  screenX: number,
): number {
  const zoom = origin.zoom > 0 && Number.isFinite(origin.zoom) ? origin.zoom : 1
  return origin.clientX + (screenX - origin.screenX) / zoom
}

interface DragOrigin {
  left: number
  width: number
  clientX: number
  screenX: number
  zoom: number
}

/** 一次拖动只归按下的那根指针。取消仅停止后续更新，之前的实时设置已经生效。 */
export function bindSliderDrag(
  track: HTMLElement,
  pointerScale: () => number,
  update: (position: number) => void,
  signal?: AbortSignal,
) {
  let pointer: number | undefined
  let origin: DragOrigin | undefined
  const events = signal ? { signal } : {}

  function release() {
    if (pointer === undefined) return
    const id = pointer
    pointer = undefined
    origin = undefined
    window.removeEventListener('blur', release)
    if (track.hasPointerCapture(id)) track.releasePointerCapture(id)
  }

  function begin(event: MouseEvent) {
    const { left, width } = track.getBoundingClientRect()
    if (width <= 0) return release()
    const { clientX, screenX } = event
    origin = { left, width, clientX, screenX, zoom: pointerScale() }
    update((clientX - left) / width)
  }

  track.addEventListener('pointerdown', event => {
    if (pointer !== undefined || !event.isPrimary || event.button !== 0 || event.defaultPrevented) return
    track.setPointerCapture(event.pointerId)
    pointer = event.pointerId
    window.addEventListener('blur', release)
    if (event.pointerType !== 'mouse') {
      event.preventDefault()
      begin(event)
    }
  }, events)
  // 鼠标的点击次数只在 mousedown 上。双击第二下交给 dblclick 复位。
  track.addEventListener('mousedown', event => {
    if (pointer === undefined || origin || event.button !== 0 || event.detail > 1) return
    begin(event)
  }, events)
  track.addEventListener('pointermove', event => {
    if (!origin || pointer !== event.pointerId) return
    const x = sliderDragX(origin, event.screenX)
    update((x - origin.left) / origin.width)
  }, events)

  function finish(event: PointerEvent) {
    if (pointer === event.pointerId) release()
  }
  track.addEventListener('pointerup', finish, events)
  track.addEventListener('pointercancel', finish, events)
  track.addEventListener('lostpointercapture', finish, events)
  signal?.addEventListener('abort', release, { once: true })
  return { release, isDragging: () => !!origin }
}
