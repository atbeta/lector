import { afterEach, beforeEach, expect, test } from 'bun:test'
import { emit, TauriEvent } from '@tauri-apps/api/event'
import { clearMocks, mockIPC, mockWindows } from '@tauri-apps/api/mocks'
import { onFileChanged, onMenu, onOpen } from '../src/platform/events.ts'
import { bindDocument } from '../src/platform/fs.ts'
import { bindWindowControls } from '../src/platform/window.ts'

const original = Object.getOwnPropertyDescriptor(globalThis, 'window')
beforeEach(() => {
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { crypto: globalThis.crypto } })
  mockWindows('doc-2')
})
afterEach(() => {
  clearMocks()
  if (original) Object.defineProperty(globalThis, 'window', original)
  else Reflect.deleteProperty(globalThis, 'window')
})

function watchMaximized(seen: boolean[]) {
  return bindWindowControls({
    onMinimize() {}, onToggleMaximize() {}, onClose() {},
    onMaximizedChange: value => seen.push(value),
  })
}

test('最大化状态只接受最新查询，解绑后未完成的查询失效', async () => {
  const seen: boolean[] = []
  const started = Promise.withResolvers<void>()
  const pending: PromiseWithResolvers<boolean>[] = []
  mockIPC(cmd => {
    if (cmd !== 'plugin:window|is_maximized') return
    const query = Promise.withResolvers<boolean>()
    pending.push(query)
    started.resolve()
    return query.promise
  }, { shouldMockEvents: true })
  const dispose = watchMaximized(seen)
  await started.promise
  const resize = () => emit(TauriEvent.WINDOW_RESIZED, { width: 900, height: 600 })
  await resize()
  pending[1]!.resolve(true)
  pending[0]!.resolve(false)
  await Bun.sleep(0)
  expect(seen).toEqual([true])
  await resize()
  dispose()
  dispose()
  pending[2]!.resolve(false)
  await Bun.sleep(0)
  expect(seen).toEqual([true])
})

test('窗口尺寸监听在卸载后才注册成功，立即退订一次且不查初值', async () => {
  const started = Promise.withResolvers<void>()
  const registration = Promise.withResolvers<number>()
  const requests: unknown[] = []
  mockIPC((cmd, payload) => {
    if (cmd === 'plugin:event|listen') {
      started.resolve()
      return registration.promise
    }
    requests.push([cmd, payload])
  })
  const dispose = watchMaximized([])
  await started.promise
  dispose()
  dispose()
  registration.resolve(88)
  await Bun.sleep(0)
  expect(requests).toEqual([['plugin:event|unlisten', { event: TauriEvent.WINDOW_RESIZED, eventId: 88 }]])
})

test('文件、监听和菜单事件只订阅当前窗口，避免定向发送被全局订阅接收', async () => {
  const requests: unknown[] = []
  mockIPC((cmd, payload) => {
    if (cmd === 'plugin:event|listen') requests.push(payload)
    return requests.length
  })
  await onOpen(() => {})
  await onFileChanged(() => {})
  await onMenu(() => {})
  expect(requests).toEqual(['lector:open', 'lector:file-changed', 'lector:menu'].map(event => ({
    event, target: { kind: 'WebviewWindow', label: 'doc-2' }, handler: expect.any(Number),
  })))
})

test('文件绑定返回归属结果，未命名和空窗口使用不同的 IPC 参数', async () => {
  const requests: unknown[] = []
  mockIPC((cmd, payload) => {
    requests.push([cmd, payload])
    return requests.length !== 1
  })
  expect(await bindDocument('/review/a.md', false)).toBe(false)
  expect(await bindDocument(null, true)).toBe(true)
  expect(await bindDocument(null, false)).toBe(true)
  expect(requests).toEqual([
    ['bind_document', { path: '/review/a.md', untitled: false }],
    ['bind_document', { path: null, untitled: true }],
    ['bind_document', { path: null, untitled: false }],
  ])
})
