import { describe, expect, test } from 'bun:test'
import { clampSidebarWidth, createSidebarPreferences, SIDEBAR_W } from '../src/sidebarPreferences.ts'

function fixture(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial))
  const prefs = createSidebarPreferences(() => ({
    getItem: key => values.get(key) ?? null,
    setItem(key, value) { values.set(key, value) },
  }))
  return { values, prefs }
}

describe('侧栏偏好', () => {
  test('未指定和损坏的开合值由布局判断，不强行收起或写回', () => {
    const { prefs, values } = fixture()
    expect(prefs.readOpen()).toBeNull()
    expect(prefs.readWidth()).toBe(SIDEBAR_W)
    expect(values.size).toBe(0)
    values.set('lector-sidebar', 'invalid')
    expect(prefs.readOpen()).toBeNull()
    expect(values.get('lector-sidebar')).toBe('invalid')
  })

  test('兼容原开合与宽度键，独立更新不会覆盖另一项', () => {
    const { prefs, values } = fixture({ 'lector-sidebar': 'closed', 'lector-sidebar-w': '320' })
    expect(prefs.readOpen()).toBe(false)
    expect(prefs.readWidth()).toBe(320)
    prefs.saveOpen(true)
    expect(values.get('lector-sidebar')).toBe('open')
    expect(prefs.readWidth()).toBe(320)
    prefs.saveWidth(347.8)
    expect(values.get('lector-sidebar-w')).toBe('348')
    expect(prefs.readOpen()).toBe(true)
    prefs.saveOpen(false)
    expect(values.get('lector-sidebar')).toBe('closed')
  })

  test('宽度按整像素夹取，读写都守住上下限', () => {
    const { prefs, values } = fixture()
    for (const [input, expected] of [[-20, 200], [200, 200], [250.49, 250], [250.5, 251], [420, 420], [900, 420]] as const) {
      expect(clampSidebarWidth(input)).toBe(expected)
      values.set('lector-sidebar-w', String(input))
      expect(prefs.readWidth()).toBe(expected)
      prefs.saveWidth(input)
      expect(values.get('lector-sidebar-w')).toBe(String(expected))
    }
  })

  test('空值、无穷和带脏后缀的宽度回退到 288px', () => {
    for (const value of ['', '   ', 'Infinity', 'NaN', '300px', '230x']) {
      expect(fixture({ 'lector-sidebar-w': value }).prefs.readWidth()).toBe(288)
    }
  })

  test('访问存储被禁用或写入超额不打断交互', () => {
    const denied = () => { throw new Error('denied') }
    const prefs = createSidebarPreferences(denied)
    expect(prefs.readOpen()).toBeNull()
    expect(prefs.readWidth()).toBe(288)
    expect(() => prefs.saveOpen(true)).not.toThrow()
    const full = createSidebarPreferences(() => ({ getItem: () => null, setItem: denied }))
    expect(() => full.saveWidth(300)).not.toThrow()
  })
})
