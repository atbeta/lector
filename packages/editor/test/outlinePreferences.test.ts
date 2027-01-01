import { describe, expect, test } from 'bun:test'
import { createOutlinePreferences, outlineKey } from '../src/outlinePreferences.ts'

function fixture(raw: string | null) {
  const writes: string[][] = []
  const prefs = createOutlinePreferences(() => ({
    getItem: key => key === 'lector-outline-collapsed' ? raw : null,
    setItem(key, value) {
      writes.push([key, value])
    },
  }))
  prefs.read()
  return { prefs, writes }
}

describe('大纲折叠偏好', () => {
  test('沿用层级与显示文字，重开换 id 不影响折叠', () => {
    const first = { id: 'a', depth: 1, text: 'A:B' }
    expect(outlineKey(first)).toBe('1:A:B')
    expect(outlineKey({ ...first, id: 'b' })).toBe(outlineKey(first))
    expect(outlineKey({ ...first, depth: 2 })).not.toBe(outlineKey(first))
  })

  test('忽略损坏和非数组数据，读偏好不写盘', () => {
    for (const raw of [null, '', '{', 'null', '"1:A"', '{"1:A":true}']) {
      const { prefs, writes } = fixture(raw)
      expect(prefs.isCollapsed('1:A')).toBe(false)
      expect(writes).toEqual([])
    }
  })

  test('过滤非字符串并去重，自动展开多个祖先只写一次，不变不写', () => {
    const { prefs, writes } = fixture('["1:A",false,"2:B","1:A",null,3,"1:C"]')
    expect(prefs.expand(['2:B', '1:A', '2:B'])).toEqual(['2:B', '1:A'])
    expect(prefs.expand(['2:B'])).toEqual([])
    expect(writes).toEqual([['lector-outline-collapsed', '["1:C"]']])
    expect(prefs.isCollapsed('1:C')).toBe(true)
    prefs.toggle('1:C')
    expect(writes.at(-1)).toEqual(['lector-outline-collapsed', '[]'])
  })

  test('禁止访问存储时手动和自动展开仍在本实例生效', () => {
    const blocked = () => { throw new Error('blocked') }
    const prefs = createOutlinePreferences(blocked)
    prefs.read()
    prefs.toggle('1:A')
    expect(prefs.isCollapsed('1:A')).toBe(true)
    expect(createOutlinePreferences(blocked).isCollapsed('1:A')).toBe(false)
    expect(prefs.expand(['1:A'])).toEqual(['1:A'])
    expect(prefs.isCollapsed('1:A')).toBe(false)
  })
})
