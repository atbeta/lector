import { describe, expect, test } from 'bun:test'
import { anchorDelta, clampZoom, displaySize, fitScale, ZOOM_MAX, ZOOM_MIN, ZOOM_STEP } from '../src/zoomMath.ts'

describe('灯箱适配与缩放倍率', () => {
  test('用户每步调整 25%，限制在 25% 到 800%', () => {
    expect(clampZoom(1 + ZOOM_STEP)).toBe(1.25)
    expect(clampZoom(1 - ZOOM_STEP)).toBe(0.75)
    expect(clampZoom(-100)).toBe(0.25)
    expect(clampZoom(100)).toBe(8)
    expect(clampZoom(NaN)).toBe(1)
  })

  test('适配不受用户倍率上下限影响，极大图和极小图都能铺到同一宽度', () => {
    const viewport = { w: 1000, h: 800 }
    expect(fitScale(1, 1, 1000, 800)).toBeGreaterThan(ZOOM_MAX)
    expect(fitScale(10000, 5000, 1000, 800)).toBeLessThan(ZOOM_MIN)
    for (const natural of [{ w: 10000, h: 5000 }, { w: 10, h: 5 }]) {
      expect(displaySize(natural, viewport, 1)).toEqual({ w: 880, h: 440 })
      expect(displaySize(natural, viewport, 1.5)).toEqual({ w: 1320, h: 660 })
    }
  })

  test('竖图按高度适配，极细边保留至少一个像素', () => {
    expect(displaySize({ w: 200, h: 400 }, { w: 1200, h: 600 }, 1)).toEqual({ w: 264, h: 528 })
    expect(displaySize({ w: 1, h: 100000 }, { w: 1200, h: 600 }, 0.25)).toEqual({ w: 1, h: 132 })
    expect(fitScale(200, 400, 1200, 600, 1)).toBe(1.5)
  })

  test('未布局和无效尺寸不产生无穷或非数倍率', () => {
    for (const n of [0, -1, NaN, Infinity]) {
      expect(fitScale(n, 10, 300, 200)).toBe(1)
      expect(fitScale(10, 10, 300, n)).toBe(1)
    }
  })
})

describe('灯箱缩放锚点', () => {
  test('从居中到溢出时扣除留白变化，缩小返回原锚点', () => {
    const pan = anchorDelta(300, 100, 400, 20, 800)
    expect(pan).toBe(120)
    expect(anchorDelta(300, 20 - pan, 800, 100 - pan, 400)).toBe(-pan)
  })

  test('已经平移过的画布按原图上的相对位置补偿', () => {
    expect(anchorDelta(100, -150, 1000, -150, 1500)).toBe(125)
    expect(anchorDelta(100, -150, 1000, -150, 1000)).toBe(0)
    expect(anchorDelta(100, 0, 0, 0, 400)).toBe(0)
  })
})
