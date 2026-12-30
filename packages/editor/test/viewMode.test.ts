import { expect, test } from 'bun:test'
import { createViewMode, nextViewMode, VIEW_MODES } from '../src/viewMode.ts'

function fixture(render: () => Promise<void> = async () => {}) {
  const events: string[] = []
  let large = false
  const mode = createViewMode({
    isLarge: () => large,
    defocus: () => events.push('defocus'),
    onChange: () => events.push(mode.getViewMode()),
    render: () => {
      events.push('render')
      return render()
    },
  })
  return { ...mode, events, setLarge: (value: boolean) => { large = value } }
}

test('直接选择与循环切档共用顺序，档位按编辑器实例隔离', async () => {
  expect(VIEW_MODES).toEqual(['read', 'edit', 'source'])
  expect(VIEW_MODES.map(nextViewMode)).toEqual(['edit', 'source', 'read'])
  const first = fixture()
  const second = fixture()
  await first.setViewMode('edit')
  expect(first.getViewMode()).toBe('edit')
  expect(second.getViewMode()).toBe('read')
  expect(second.events).toEqual([])
})

test('从编辑回到阅读先清聚焦块，重复选档没有副作用', async () => {
  const mode = fixture()
  await mode.setViewMode('read')
  await mode.setViewMode('edit')
  await mode.setViewMode('edit')
  await mode.setViewMode('read')
  expect(mode.events).toEqual(['edit', 'defocus', 'read'])
})

test('进出源码档先同步档位再重画，切换完成只等待一次渲染', async () => {
  let finish!: () => void
  const painting = new Promise<void>(resolve => { finish = resolve })
  const mode = fixture(() => painting)
  let done = false
  const pending = mode.setViewMode('source').then(() => { done = true })
  expect(mode.events).toEqual(['source', 'render'])
  await mode.setViewMode('source')
  expect(done).toBe(false)
  finish()
  await pending
  expect(done).toBe(true)
  await mode.setViewMode('read')
  expect(mode.events).toEqual(['source', 'render', 'read', 'render'])
})

test('大文件锁定源码档且不重画块，回到普通文档后可以切档', async () => {
  const mode = fixture()
  mode.setLarge(true)
  await mode.setViewMode('source')
  await mode.setViewMode('read')
  await mode.setViewMode('edit')
  expect(mode.getViewMode()).toBe('source')
  expect(mode.events).toEqual(['source'])
  mode.setLarge(false)
  await mode.setViewMode('edit')
  expect(mode.events).toEqual(['source', 'edit', 'render'])
})
