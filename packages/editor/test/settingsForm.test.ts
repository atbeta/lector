import { expect, test } from 'bun:test'
import { DEFAULT_SETTINGS, imagePipeline, normalizeSettings, withReadingTheme, type EditorSettings } from '@lector/core'
import { createInteractionLifetime } from '../src/interactionLifecycle.ts'
import { createSettingsForm } from '../src/settingsForm.ts'

function fixture(initial: Partial<EditorSettings> = {}) {
  const lifetime = createInteractionLifetime()
  const listeners = new Set<(s: EditorSettings) => void>()
  const writes: EditorSettings[] = []
  let settings = normalizeSettings(initial)
  const read = () => ({ ...settings })
  function publish(next: EditorSettings) {
    settings = normalizeSettings(next)
    listeners.forEach(sync => sync(settings))
  }
  const form = createSettingsForm(lifetime, {
    read,
    write(next) {
      writes.push(next)
      publish(next)
    },
    subscribe(sync) {
      listeners.add(sync)
      return () => listeners.delete(sync)
    },
  })
  function browse() {
    const pending = Promise.withResolvers<string | null>()
    const done = form.browse(() => pending.promise)
    return { ...pending, done }
  }
  return { form, read, writes, listeners, publish, browse, dispose: lifetime.dispose }
}

test('表单共用一个订阅，初始同步与外部修改都不回写，下一次提交合并最新值', () => {
  const { form, publish, listeners, writes, read } = fixture()
  const zooms: number[] = []
  const sizes: number[] = []
  form.watch(s => zooms.push(s.uiZoom))
  form.watch(s => sizes.push(s.fontSize))
  expect(listeners.size).toBe(1)
  publish({ ...read(), uiZoom: 125 })
  expect(writes).toHaveLength(0)
  form.patch({ fontSize: 21 })
  expect(zooms).toEqual([100, 125, 125])
  expect(sizes).toEqual([17, 17, 21])
  expect(writes).toEqual([{ ...DEFAULT_SETTINGS, uiZoom: 125, fontSize: 21 }])
})

test('阅读主题与预设排版一次提交，保留独立的明暗和缩放偏好', () => {
  const { form, read, writes } = fixture({ theme: 'dark', uiZoom: 125, fontSize: 22, imageCommand: 'upload' })
  const expected = withReadingTheme(read(), 'book')
  form.readingTheme('book')
  expect(writes).toEqual([expected])
  expect(read()).toEqual(expected)
})

test('关闭副本同时启用自动上传，重新打开副本不替用户关掉自动上传', () => {
  const { form, writes, read } = fixture({ imageCommand: 'picgo upload', imageUploadAuto: false })
  form.setImageCopy(false)
  expect(writes).toHaveLength(1)
  expect(writes[0]).toMatchObject({ imageCopy: false, imageUploadAuto: true })
  expect(imagePipeline(read()).upload).toBe('auto')
  form.setImageCopy(true)
  expect(read()).toMatchObject({ imageCopy: true, imageUploadAuto: true })
})

test('手输命令只选用，完整路径去重置顶，移除当前应用回退系统默认', () => {
  const { form, read } = fixture({ externalAppRecent: ['/usr/bin/a', '/usr/bin/b'] })
  form.addApp('  code  ')
  expect(read()).toMatchObject({ externalApp: 'code', externalAppRecent: ['/usr/bin/a', '/usr/bin/b'] })
  form.addApp('/usr/bin/b')
  expect(read().externalAppRecent).toEqual(['/usr/bin/b', '/usr/bin/a'])
  form.removeApp('/usr/bin/a')
  expect(read().externalApp).toBe('/usr/bin/b')
  form.removeApp('/usr/bin/b')
  expect(read()).toMatchObject({ externalApp: '', externalAppRecent: [] })
})

test('选择器返回时基于最新最近列表提交，不回滚途中改过的参数和字体', async () => {
  const { browse, publish, writes, read } = fixture()
  const pending = browse()
  publish({ ...read(), externalAppRecent: ['/usr/bin/b'], externalAppArgs: ['--wait'], fontSize: 19 })
  pending.resolve('/usr/bin/a')
  await pending.done
  expect(writes).toHaveLength(1)
  expect(read()).toMatchObject({
    externalApp: '/usr/bin/a', externalAppRecent: ['/usr/bin/a', '/usr/bin/b'], externalAppArgs: ['--wait'], fontSize: 19,
  })
})

test('最后一次选择优先，取消新选择也不能重新采纳旧结果', async () => {
  const { browse, writes } = fixture()
  const first = browse()
  const second = browse()
  second.resolve(null)
  await second.done
  first.resolve('/usr/bin/late')
  await first.done
  expect(writes).toHaveLength(0)
})

test('等待选择期间同值重选、恢复默认和外部切换都会使旧选择失效', async () => {
  const { form, browse, writes, publish, read } = fixture()
  const select = browse()
  form.selectApp('')
  select.resolve('/usr/bin/old')
  await select.done
  const reset = browse()
  form.reset()
  reset.resolve('/usr/bin/old')
  await reset.done
  const changed = browse()
  publish({ ...read(), externalApp: '/usr/bin/new' })
  changed.resolve('/usr/bin/old')
  await changed.done
  expect(writes).toEqual([DEFAULT_SETTINGS, DEFAULT_SETTINGS])
  expect(read().externalApp).toBe('/usr/bin/new')
})

test('释放后注销绑定，旧控件和未完成的选择都不能写入', async () => {
  const { form, browse, writes, listeners, dispose, publish } = fixture()
  let calls = 0
  form.watch(() => calls++)
  const pending = browse()
  dispose()
  dispose()
  publish(DEFAULT_SETTINGS)
  form.patch({ fontSize: 21 })
  form.readingTheme('book')
  form.reset()
  pending.resolve('/usr/bin/late')
  await pending.done
  expect(calls).toBe(1)
  expect(listeners.size).toBe(0)
  expect(writes).toHaveLength(0)
})
