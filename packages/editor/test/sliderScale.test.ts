import { expect, test } from 'bun:test'
import { sliderDragX } from '../src/sliderDrag.ts'
import { adjacentStop, createSliderScale, sliderStopAt, sliderStopPos } from '../src/sliderScale.ts'

test('线性档位以最小值为起点，吸附后不越界，末端可选非整步的最大值', () => {
  const scale = createSliderScale(3, 16, 4)
  expect([-1, 0, 2 / 13, 4 / 13, 12 / 13, 1, 2].map(scale.valueAt)).toEqual([3, 3, 7, 7, 15, 16, 16])
  expect(scale.position(7)).toBeCloseTo(4 / 13)
  expect(scale.position(2)).toBe(0)
  expect(scale.position(17)).toBe(1)
  expect(scale.move(3, -1)).toBe(3)
  expect(scale.move(15, 1)).toBe(16)
})

test('行距连续步进无浮点尾差，同一档位的拖动与键盘结果一致', () => {
  const scale = createSliderScale(1.2, 2.6, 0.05)
  let current = 1.2
  for (let i = 1; i <= 28; i++) {
    current = scale.move(current, 1)
    expect(current).toBe((120 + i * 5) / 100)
    expect(scale.valueAt(scale.position(current))).toBe(current)
  }
  for (let i = 0; i < 28; i++) current = scale.move(current, -1)
  expect(current).toBe(1.2)
})

test('非等距档位在轨道上等分，旧值保留插值，键盘按方向选邻档', () => {
  const stops = [10, 20, 80]
  const scale = createSliderScale(10, 80, 5, stops)
  expect(scale.position(50)).toBe(0.75)
  expect(scale.valueAt(0.75)).toBe(80)
  expect(scale.valueAt(0.749)).toBe(20)
  expect(scale.move(50, -1)).toBe(20)
  expect(scale.move(50, 1)).toBe(80)
  expect(scale.move(80, 1)).toBe(80)
  expect(scale.move(10, -1)).toBe(10)
  expect(adjacentStop(stops, 50, 0)).toBe(50)
})

test('空档和单档退回线性刻度，零跨度没有无效的百分比', () => {
  expect(sliderStopAt([], 1)).toBe(0)
  expect(sliderStopAt([9], 1)).toBe(9)
  expect(sliderStopPos([9], 1)).toBe(0)
  expect(adjacentStop([], 10, 1)).toBe(10)
  for (const stops of [[], [9]]) {
    const scale = createSliderScale(0, 10, 1, stops)
    expect(scale.valueAt(0.5)).toBe(5)
    expect(scale.move(5, 1)).toBe(6)
  }
  const fixed = createSliderScale(7, 7, 1)
  expect(fixed.position(7)).toBe(0)
  expect(fixed.valueAt(0.5)).toBe(7)
})

test('拖动使用按下时的屏幕坐标，倍率无效时按原始位移换算', () => {
  const origin = { screenX: -500, clientX: 300, zoom: 1.25 }
  expect(sliderDragX(origin, -550)).toBe(260)
  for (const zoom of [0, -1, NaN, Infinity]) {
    expect(sliderDragX({ ...origin, zoom }, -550)).toBe(250)
  }
})
