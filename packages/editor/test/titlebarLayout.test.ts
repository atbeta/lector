import { expect, test } from 'bun:test'
import { titlebarLayout } from '../src/titlebarLayout.ts'

const wide = {
  bar: { left: 0, right: 1200 },
  text: { left: 344, right: 1144 },
  leadWidth: 97,
  actions: { left: 1014, width: 176 },
  moreWidth: 26,
}

test('按正文中心计算标题宽度，绝对定位的更多按钮需单独留出空隙', () => {
  expect(titlebarLayout(wide)).toEqual({
    clampLeft: 344, clampRight: 56, inset: 344, titleMax: 448, actionsWidth: 198,
  })
  expect(titlebarLayout({ ...wide, moreWidth: 0 }).titleMax).toBe(512)
})

test('窄窗口优先保留两侧控件，标题宽度不为负数', () => {
  const narrow = {
    ...wide, bar: { left: 0, right: 480 }, text: { left: 320, right: 450 },
    actions: { left: 294, width: 176 },
  }
  expect(titlebarLayout(narrow)).toEqual({
    clampLeft: 320, clampRight: 30, inset: 185, titleMax: 0, actionsWidth: 198,
  })
  expect(titlebarLayout({ ...narrow, leadWidth: 300 }).inset).toBe(14)
})

test('正文边界相对标题栏取整，操作区缺省时清除旧的宽度限制', () => {
  expect(titlebarLayout({
    ...wide, bar: { left: 40, right: 1240 }, text: { left: 50.2, right: 1183.8 }, actions: null,
  })).toEqual({ clampLeft: 10, clampRight: 56, inset: 14, titleMax: null, actionsWidth: null })
})
