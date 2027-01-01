import { describe, expect, test } from 'bun:test'
import { svgNaturalSizeFromSource } from '../src/zoomMedia.ts'

describe('灯箱 SVG 设计尺寸', () => {
  const svg = `<svg width="100%" height="60" viewBox='-1, 0, 120.5, 80'><rect width="1" height="2"/></svg>`

  test('内联标记、百分号编码与 base64 使用同一份 viewBox', () => {
    for (const src of [
      svg,
      'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg),
      'data:image/svg+xml;base64,' + btoa(svg),
    ]) {
      expect(svgNaturalSizeFromSource(src)).toEqual({ w: 120.5, h: 80 })
    }
  })

  test('只有根节点的绝对宽高可作为回退', () => {
    expect(svgNaturalSizeFromSource('<svg width="80px" height="20.5"/>')).toEqual({ w: 80, h: 20.5 })
    expect(svgNaturalSizeFromSource('<svg width="100%" height="40"><rect width="50" height="50"/></svg>')).toBeNull()
    expect(svgNaturalSizeFromSource('<svg data-width="10" height="20"/>')).toBeNull()
    expect(svgNaturalSizeFromSource('<svg><svg viewBox="0 0 12 12"/></svg>')).toBeNull()
  })

  test('畸形尺寸、损坏编码和非 SVG 数据交给图片加载流程', () => {
    for (const src of [
      '<svg viewBox="0 0 Infinity 200"/>', '<svg viewBox="0 0 -100 40"/>', '<svg width="10" height="0"/>',
      'data:image/svg+xml;base64,???', 'data:image/svg+xml,%zz', 'data:image/svg+xml',
      'data:image/png;base64,' + btoa(svg), 'images/example.png',
    ]) {
      expect(svgNaturalSizeFromSource(src)).toBeNull()
    }
  })
})
