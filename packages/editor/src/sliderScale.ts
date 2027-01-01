function clamp(n: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, n))
}

/**
 * 把 0–1 的轨道位置收成最近的一档。各档沿轨道等分。
 * 半档边界用四舍五入，靠右的那一档胜出。
 */
export function sliderStopAt(stops: readonly number[], pos: number): number {
  if (stops.length === 0) return 0
  if (stops.length === 1) return stops[0]!
  const p = clamp(pos, 0, 1)
  const idx = Math.round(p * (stops.length - 1))
  return stops[Math.min(stops.length - 1, Math.max(0, idx))]!
}

/**
 * 数值在等分档上的位置（0–1）。
 * 刚好落在某一档上时对准该档；落在两档之间时按数值比例插在这两档中间。超出两端则贴边。
 */
export function sliderStopPos(stops: readonly number[], value: number): number {
  const last = stops.length - 1
  if (last <= 0) return 0
  if (value <= stops[0]!) return 0
  if (value >= stops[last]!) return 1
  let i = 0
  while (i < last - 1 && stops[i + 1]! <= value) i++
  const a = stops[i]!
  const b = stops[i + 1]!
  const t = b === a ? 0 : (value - a) / (b - a)
  return (i + t) / last
}

/** 方向键：走向比当前值更高或更低的相邻一档。 */
export function adjacentStop(stops: readonly number[], current: number, delta: number): number {
  if (!stops.length) return current
  if (delta > 0) {
    const i = stops.findIndex((v) => v > current)
    return i < 0 ? stops[stops.length - 1]! : stops[i]!
  }
  if (delta < 0) {
    for (let i = stops.length - 1; i >= 0; i--) {
      if (stops[i]! < current) return stops[i]!
    }
    return stops[0]!
  }
  return current
}

/** 轨道只处理 0–1 位置。程序传入的旧值可落在两档之间，用户拖动时才吸附。 */
export function createSliderScale(min: number, max: number, step: number, stops?: readonly number[]) {
  const ticks = stops && stops.length >= 2 ? stops : null
  const limit = (value: number) => clamp(Number.isFinite(value) ? value : min, min, max)
  // 去掉 0.05 这类小数重复步进积累的浮点尾差，避免同一档重复回写。
  const rounded = (value: number) => limit(Number(value.toPrecision(14)))

  function position(value: number): number {
    if (max <= min) return 0
    if (ticks) return sliderStopPos(ticks, limit(value))
    return (limit(value) - min) / (max - min)
  }

  function valueAt(position: number): number {
    const pos = clamp(position, 0, 1)
    if (ticks) return sliderStopAt(ticks, pos)
    if (pos === 1) return max
    return rounded(min + Math.round(pos * (max - min) / step) * step)
  }

  function move(value: number, direction: 1 | -1): number {
    if (ticks) return adjacentStop(ticks, value, direction)
    return rounded(value + direction * step)
  }

  return { limit, position, valueAt, move }
}
