// 兼容原有控件入口。原生缩放由这里接入，底层控件无需加载窗口或设置模块。
import { uiZoomPointerScale } from '@lector/shell-web'
import { createSlider, type SliderOptions } from './slider.ts'

export { Segmented } from './segmented.ts'
export { Switch, type SwitchEl } from './switch.ts'
export { sliderDragX } from './sliderDrag.ts'
export { sliderStopAt, sliderStopPos } from './sliderScale.ts'
export type { SliderOptions }

export function Slider(
  value: number,
  min: number,
  max: number,
  step: number,
  onChange: (v: number) => void,
  format: (n: number) => string = (n) => String(n),
  opts: SliderOptions = {},
) {
  return createSlider({ value, min, max, step, onChange, format, pointerScale: uiZoomPointerScale, ...opts })
}
