import { h } from './domElement.ts'
import { bindSliderDrag } from './sliderDrag.ts'
import { createSliderScale } from './sliderScale.ts'

export interface SliderOptions {
  /** 「家」的位置：轨道上打刻度，双击弹回这里。不传就不画、也不响应双击。 */
  home?: number
  /** 双击复位的提示（写在 title 上，侧栏宽度已经用过同一句）。 */
  resetTip?: string
  /**
   * 离散档。给出后轨道按档等分：点击、拖动、方向键都进最近的一档，不再按 step 线性取整。
   * 档与档的数值间距可以不等（界面缩放的 125 与 150），等分是为了每一档一样好点。
   */
  stops?: readonly number[]
  signal?: AbortSignal
}

interface SliderConfig extends SliderOptions {
  value: number
  min: number
  max: number
  step: number
  onChange(value: number): void
  format(value: number): string
  pointerScale(): number
}

/** 读数与滑块分开挂载。程序同步不回写，拖动期间由用户控制当前值。 */
export function createSlider({
  value, min, max, step, onChange, format, pointerScale, stops, home, resetTip, signal,
}: SliderConfig) {
  const root = h('div', 'slider')
  const readout = h('span', 'slider-value')
  const track = h('div', 'slider-track')
  const fill = h('div', 'slider-fill')
  const homeTick = h('div', 'slider-home')
  const thumb = h('div', 'slider-thumb')
  track.append(fill, homeTick, thumb)
  root.appendChild(track)
  root.setAttribute('role', 'slider')
  root.setAttribute('aria-valuemin', String(min))
  root.setAttribute('aria-valuemax', String(max))
  root.tabIndex = 0

  const scale = createSliderScale(min, max, step, stops)
  const percent = (v: number) => `${scale.position(v) * 100}%`
  let current = scale.limit(value)
  const drag = bindSliderDrag(track, pointerScale, position => commit(scale.valueAt(position)), signal)

  function render() {
    fill.style.width = thumb.style.left = percent(current)
    readout.textContent = format(current)
    root.setAttribute('aria-valuenow', String(current))
    root.setAttribute('aria-valuetext', readout.textContent)
  }

  function set(next: number) {
    if (signal?.aborted || drag.isDragging()) return
    current = scale.limit(next)
    render()
  }

  function setHome(next: number | undefined) {
    if (signal?.aborted) return
    home = next !== undefined && Number.isFinite(next) ? scale.limit(next) : undefined
    homeTick.hidden = home === undefined
    if (home !== undefined) homeTick.style.left = percent(home)
    if (home !== undefined && resetTip) root.title = resetTip
    else root.removeAttribute('title')
  }

  function commit(next: number) {
    if (next === current || signal?.aborted) return
    current = next
    render()
    onChange(next)
  }

  const events = signal ? { signal } : {}
  root.addEventListener('dblclick', event => {
    if (event.defaultPrevented || event.button !== 0 || home === undefined) return
    event.preventDefault()
    drag.release()
    commit(home)
  }, events)
  root.addEventListener('keydown', event => {
    if (event.defaultPrevented || event.isComposing || drag.isDragging()) return
    let next: number
    switch (event.key) {
      case 'ArrowRight': case 'ArrowUp': next = scale.move(current, 1); break
      case 'ArrowLeft': case 'ArrowDown': next = scale.move(current, -1); break
      case 'Home':
        if (home === undefined) return
        next = home
        break
      default: return
    }
    event.preventDefault()
    commit(next)
  }, events)

  render()
  setHome(home)
  return { root, readout, set, setHome }
}
