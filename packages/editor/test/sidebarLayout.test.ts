import { describe, expect, test } from 'bun:test'
import { readingWidthPx, sidebarFits } from '../src/sidebarLayout.ts'
import { SIDEBAR_W } from '../src/sidebarPreferences.ts'

describe('侧栏初始布局', () => {
  test('设置返回前的 rem 和之后的 px 按相同像素值比较', () => {
    expect(readingWidthPx(' 50rem ', 16)).toBe(800)
    expect(readingWidthPx('800px', 18)).toBe(800)
    expect(readingWidthPx('42.5rem', 20)).toBe(850)
  })

  test('缺失、无效或无法换算的列宽退回默认正文宽度', () => {
    for (const value of ['', '0px', '1.2.3rem', '-5px', '100%', '50em']) {
      expect(readingWidthPx(value, 16)).toBe(800)
    }
    expect(readingWidthPx('50rem', NaN)).toBe(800)
  })

  test('默认侧栏在 1200px 刚好能展开，窄窗初始收起', () => {
    expect(sidebarFits(1200, SIDEBAR_W, 800)).toBe(true)
    expect(sidebarFits(1199, SIDEBAR_W, 800)).toBe(false)
    expect(sidebarFits(900, SIDEBAR_W, 800)).toBe(false)
  })

  test('用户调宽侧栏或更换阅读列宽后重新计算所需空间', () => {
    expect(sidebarFits(1200, 420, 800)).toBe(false)
    expect(sidebarFits(1200, SIDEBAR_W, 1000)).toBe(false)
    expect(sidebarFits(900, SIDEBAR_W, 480)).toBe(true)
    expect(sidebarFits(1332, 420, 800)).toBe(true)
  })
})
