import { expect, test } from 'bun:test'
import { DEFAULT_SETTINGS, type EditorSettings } from '@lector/core'
import { createExternalAppCommands } from '../src/externalAppCommands.ts'
import { t } from '../src/i18n.ts'

function fixture() {
  const calls: string[][] = []
  const messages: string[] = []
  const writes: EditorSettings[] = []
  let path: string | null = '/docs/note.md'
  let settings = { ...DEFAULT_SETTINGS }
  const io = {
    async openWithApp(file: string, app: string, args: string[]) { calls.push(['app', file, app, ...args]) },
    async openWithDefault(file: string) { calls.push(['default', file]) },
    async revealInFolder(file: string) { calls.push(['reveal', file]) },
  }
  const commands = createExternalAppCommands({
    io, getPath: () => path,
    getSettings: () => settings,
    setSettings(next) { writes.push(next); settings = next },
    notify: message => messages.push(message),
  })
  return {
    ...commands, io, calls, writes, messages,
    setPath(next: string | null) { path = next },
    change(patch: Partial<EditorSettings>) { settings = { ...settings, ...patch } },
  }
}

test('空窗口、未命名和相对路径都不向壳发送命令', async () => {
  const f = fixture()
  for (const path of [null, '未命名.md', 'docs/a.md']) {
    f.setPath(path)
    expect(f.currentDiskPath()).toBeNull()
    await f.openDefaultApp()
    await f.revealCurrent()
  }
  expect(f.calls).toEqual([])
  expect(f.messages).toEqual(Array(6).fill(t('menuNeedDiskFile')))
})

test('系统默认应用和文件定位总是读取当前路径，不记录外部应用', async () => {
  const f = fixture()
  f.change({ externalApp: '  ' })
  expect(f.openWithLabel()).toBe(t('menuOpenDefault'))
  await f.openDefaultApp()
  const unc = '\\\\server\\share\\note.md'
  f.setPath(unc)
  f.change({ externalApp: '/Apps/A.app' })
  await f.revealCurrent()
  expect(f.calls).toEqual([['default', '/docs/note.md'], ['reveal', unc]])
  expect(f.writes).toEqual([])
})

test('菜单名去掉扩展名，执行仍保留完整路径和参数边界，重复使用不重复写设置', async () => {
  const f = fixture()
  const app = 'C:\\Program Files\\Notes.exe'
  const path = 'D:\\My Docs\\文档.md'
  f.setPath(path)
  f.change({ externalApp: ' ' + app + ' ', externalAppArgs: ['--profile', 'A B'], externalAppRecent: ['B', app] })
  expect(f.openWithLabel()).toBe(t('menuOpenWith', { app: 'Notes' }))
  await f.openDefaultApp()
  await f.openDefaultApp()
  expect(f.calls).toEqual(Array(2).fill(['app', path, app, '--profile', 'A B']))
  expect(f.writes.map(s => s.externalAppRecent)).toEqual([[app, 'B']])
})

test('并发启动分别使用调用时的参数，回执合并最新设置和其他应用的记录', async () => {
  const f = fixture()
  const first = Promise.withResolvers<void>()
  f.io.openWithApp = async (path, app, args) => {
    f.calls.push([path, app, ...args])
    if (app === 'A') await first.promise
  }
  f.change({ externalApp: 'A', externalAppArgs: ['--read'] })
  const pending = f.openDefaultApp()
  f.change({ externalApp: 'B', externalAppArgs: [], fontSize: 20 })
  f.setPath('/b.md')
  await f.openDefaultApp()
  first.resolve()
  await pending
  expect(f.calls).toEqual([['/docs/note.md', 'A', '--read'], ['/b.md', 'B']])
  expect(f.writes.at(-1)).toMatchObject({
    externalApp: 'B', externalAppArgs: [], fontSize: 20, externalAppRecent: ['A', 'B'],
  })
})

test('默认应用、指定应用和文件定位失败时提示，均不变更使用记录', async () => {
  const f = fixture()
  const fail = async () => { throw new Error('offline') }
  f.io.openWithApp = f.io.openWithDefault = f.io.revealInFolder = fail
  await f.openDefaultApp()
  f.change({ externalApp: 'A' })
  await f.openDefaultApp()
  await f.revealCurrent()
  expect(f.messages).toEqual(Array(3).fill(t('openFailed')))
  expect(f.writes).toEqual([])
})

test('窗口释放后不再发命令，已发命令的成功和失败也不再写设置或提示', async () => {
  const f = fixture()
  const open = Promise.withResolvers<void>()
  const reveal = Promise.withResolvers<void>()
  f.change({ externalApp: 'A' })
  f.io.openWithApp = () => open.promise
  f.io.revealInFolder = () => reveal.promise
  const pending = Promise.all([f.openDefaultApp(), f.revealCurrent()])
  f.dispose()
  open.resolve()
  reveal.reject(new Error('offline'))
  await pending
  f.change({ externalApp: '' })
  await f.openDefaultApp()
  expect(f.messages).toEqual([])
  expect(f.writes).toEqual([])
  expect(f.calls).toEqual([])
})
