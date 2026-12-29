import { afterEach, beforeEach, expect, test } from 'bun:test'
import { clearMocks, mockIPC, mockWindows } from '@tauri-apps/api/mocks'
import { onFileChanged, onMenu, onOpen } from '../src/platform/events.ts'
import { bindDocument } from '../src/platform/fs.ts'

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
