import { expect, test } from 'bun:test'
import { nativeMenuAction } from '../src/appCommands.ts'

test('原生菜单与键盘命令共用文件、视图和工具动作', () => {
  expect(nativeMenuAction('new')).toEqual({ kind: 'new-document' })
  expect(nativeMenuAction('outline')).toEqual({ kind: 'toggle-outline' })
  expect(nativeMenuAction('settings')).toEqual({ kind: 'open-settings' })
  for (const kind of ['open', 'save', 'save-as', 'reload', 'export-pdf', 'open-default', 'reveal',
    'find', 'insert-image', 'theme'] as const) {
    expect(nativeMenuAction(kind)).toEqual({ kind })
  }
})

test('界面缩放和正文字号使用独立命令，重置方向是零', () => {
  for (const kind of ['ui-zoom', 'font-size'] as const) {
    expect(nativeMenuAction(kind + '-in')).toEqual({ kind, dir: 1 })
    expect(nativeMenuAction(kind + '-out')).toEqual({ kind, dir: -1 })
    expect(nativeMenuAction(kind + '-reset')).toEqual({ kind, dir: 0 })
  }
})

test('未知原生动作和仅限快捷键的命令不会直接透传', () => {
  for (const name of ['', 'toString', 'close-window', 'insert-paragraph-after', 'set-mode', 'ui-zoom']) {
    expect(nativeMenuAction(name)).toBeNull()
  }
})
