import { expect, test } from 'bun:test'
import { createFileEvents } from '../src/fileEvents.ts'

test('已注册的事件只释放一次，释放前发起的关闭确认不能再销毁窗口', async () => {
  const decision = Promise.withResolvers<boolean>()
  let close!: () => Promise<'close' | 'stay'>
  let open!: (event: { path: string }) => void
  let changed!: (event: { path: string; mtime_ms: number }) => void
  const calls: string[] = []
  const stopped: string[] = []
  const events = createFileEvents({
    io: {
      detectEnv: () => 'shell',
      async onOpen(handler) { open = handler; return () => stopped.push('open') },
      async onFileChanged(handler) { changed = handler; return () => stopped.push('changed') },
      async onCloseRequest(handler) { close = handler; return () => stopped.push('close') },
    },
    async openPath(path) { calls.push(path) },
    async onFileChanged(event) { calls.push('changed ' + event.path) },
    canCloseWindow() { calls.push('confirm'); return decision.promise },
    hasUnsavedChanges: () => true,
  })
  events.bindShellEvents()
  events.bindCloseGuard()
  await Promise.resolve()
  open({ path: '/a.md' })
  changed({ path: '/a.md', mtime_ms: 2 })
  const pending = close()
  events.dispose()
  events.dispose()
  events.bindCloseGuard()
  events.bindShellEvents()
  decision.resolve(true)
  expect(await pending).toBe('stay')
  expect(await close()).toBe('stay')
  open({ path: '/b.md' })
  changed({ path: '/b.md', mtime_ms: 3 })
  expect(calls).toEqual(['/a.md', 'changed /a.md', 'confirm'])
  expect(stopped.sort()).toEqual(['changed', 'close', 'open'])
})
