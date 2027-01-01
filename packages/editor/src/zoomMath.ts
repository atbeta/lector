export const ZOOM_MIN = 0.25
export const ZOOM_MAX = 8
export const ZOOM_STEP = 0.25
export const VIEWPORT_FILL = 0.88

export interface ZoomSize {
  w: number
  h: number
}

export function clampZoom(z: number): number {
  return Number.isNaN(z) ? 1 : Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, z))
}

/** 100% 表示看全。上下限只约束用户倍率，不能限制大图的初始缩小比例。 */
export function fitScale(natW: number, natH: number, viewW: number, viewH: number, fill = VIEWPORT_FILL): number {
  if (![natW, natH, viewW, viewH, fill].every(n => Number.isFinite(n) && n > 0)) return 1
  return Math.min(viewW / natW, viewH / natH) * fill
}

export function displaySize(natural: ZoomSize, viewport: ZoomSize, zoom: number): ZoomSize {
  const scale = fitScale(natural.w, natural.h, viewport.w, viewport.h) * zoom
  return {
    w: Math.max(1, Math.round(natural.w * scale)),
    h: Math.max(1, Math.round(natural.h * scale)),
  }
}

/** 用缩放前后的实际边界补偿居中留白。滚动越界由容器自行限位。 */
export function anchorDelta(point: number, start: number, size: number, nextStart: number, nextSize: number): number {
  if (size <= 0 || nextSize <= 0) return 0
  const fraction = (point - start) / size
  return nextStart + fraction * nextSize - point
}
