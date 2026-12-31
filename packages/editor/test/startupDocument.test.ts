import { afterEach, beforeEach, expect, test } from 'bun:test'
import { openStartupDocument } from '../src/startupDocument.ts'

// 模拟壳环境，文件控制器用可控回执替代，不依赖 DOM 或真实 IPC。
const original = Object.getOwnPropertyDescriptor(globalThis, 'window')
beforeEach(() => {
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { __TAURI_INTERNALS__: {} } })
})
afterEach(() => {
  if (original) Object.defineProperty(globalThis, 'window', original)
  else Reflect.deleteProperty(globalThis, 'window')
})

function fixture() {
  const log: string[] = []
  let pending: Promise<void> | null = null
  let current = true
  const files = {
    loadSession() { log.push('sample') },
    renderEmptyState() { log.push('empty') },
    async openPending() { log.push('shell') },
    pendingOpen() { log.push('check'); return pending },
  }
  return {
    log,
    start: () => openStartupDocument(files, () => current),
    invalidate() { current = false },
    beginOpen() {
      const request = Promise.withResolvers<void>()
      pending = request.promise
      return () => {
        if (pending === request.promise) pending = null
        request.resolve()
      }
    },
  }
}

test('壳启动没有竞争时直接取待打开路径，不加载样例', async () => {
  const app = fixture()
  await app.start()
  expect(app.log).toEqual(['check', 'shell'])
})

test('原会话已结束时不查询正在进行的打开，也不取壳路径', async () => {
  const app = fixture()
  app.invalidate()
  await app.start()
  expect(app.log).toEqual([])
})

test('打开期间换会话或离开页面，回执不能恢复启动任务', async () => {
  const app = fixture()
  const finish = app.beginOpen()
  const startup = app.start()
  app.invalidate()
  finish()
  await startup
  expect(app.log).toEqual(['check'])
})

test('连续打开时等最后一笔取消再取壳路径，不能抢先覆盖正在打开的文件', async () => {
  const app = fixture()
  const finishFirst = app.beginOpen()
  const startup = app.start()
  const finishSecond = app.beginOpen()
  finishFirst()
  await Promise.resolve()
  expect(app.log).toEqual(['check', 'check'])
  finishSecond()
  await startup
  expect(app.log).toEqual(['check', 'check', 'check', 'shell'])
})
