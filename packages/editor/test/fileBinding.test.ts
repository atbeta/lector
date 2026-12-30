import { expect, test } from 'bun:test'
import type { ReadResult } from '@lector/shell-web'
import { createFileBinding } from '../src/fileBinding.ts'
import type { FileState } from '../src/documentFile.ts'
import { createFileOpen } from '../src/fileOpen.ts'

const initial: FileState = {
  sessionId: 1, baselineId: 0, revision: 0, path: '/a.md', mtimeMs: 1,
  dirty: false, saving: false, canRecover: true,
}

function fixture(env: 'shell' | 'browser' = 'shell') {
  let version = initial
  const calls: Array<[string | null, boolean]> = []
  const errors: unknown[] = []
  const loaded: string[] = []
  const state = () => version
  const io = {
    detectEnv: () => env,
    bindDocument: async (_path: string | null, _untitled: boolean) => true,
    takePendingOpen: async (): Promise<string | null> => null,
    pickAndRead: async (): Promise<ReadResult | null> => null,
    read: async (path: string) => ({ path, content: path, mtime_ms: 1, byte_len: path.length }),
  }
  const binding = createFileBinding({
    state, onError: err => errors.push(err),
    io: {
      detectEnv: io.detectEnv,
      bindDocument(path, untitled) {
        calls.push([path, untitled])
        return io.bindDocument(path, untitled)
      },
    },
  })
  const opening = createFileOpen({
    state, io, binding, persistToDisk: async () => false,
    loadSession: path => loaded.push(path),
    closeSession: () => loaded.push('closed'),
    discard: () => loaded.push('discard'),
    showLoading() {}, renderEmptyState() {}, cancelReload() {},
  })
  return { calls, errors, loaded, binding, opening, io, set: (change: Partial<FileState>) => {
    version = { ...version, ...change }
  } }
}

test('磁盘、未命名和空窗的壳绑定互不混淆', async () => {
  const { calls, binding } = fixture()
  const windows = 'C:\\notes\\a.md'
  for (const path of [windows, 'Untitled.md', null]) {
    await binding.replace(initial, path, () => true, () => {})
  }
  expect(calls).toEqual([[windows, false], [null, true], [null, false]])
  expect(binding.pending()).toBeNull()
})

test('换绑后输入使请求失效，必须等原路径恢复后才开始下一笔', async () => {
  const { binding, calls, set, io, loaded, opening } = fixture()
  const first = Promise.withResolvers<boolean>()
  const rollback = Promise.withResolvers<boolean>()
  const reverting = Promise.withResolvers<void>()
  io.bindDocument = async path => {
    if (path === '/b.md') return first.promise
    if (path === '/a.md') {
      reverting.resolve()
      return rollback.promise
    }
    return true
  }
  const old = binding.replace(initial, '/b.md', () => true, () => loaded.push('old'))
  set({ revision: 1 })
  const next = opening.openPath('/c.md')
  first.resolve(true)
  await reverting.promise
  expect(calls).toEqual([['/b.md', false], ['/a.md', false]])
  expect(loaded).toEqual([])
  expect(await opening.canCloseWindow(false)).toBe(false)
  rollback.resolve(true)
  await Promise.all([old, next])
  expect(calls.at(-1)).toEqual(['/c.md', false])
  expect(loaded).toEqual(['/c.md'])
  expect(binding.pending()).toBeNull()
})

test('换绑被别窗拒绝或 IPC 报错不提交，下一次仍可打开', async () => {
  const { opening, loaded, errors, io } = fixture()
  io.bindDocument = async path => {
    if (path === '/error.md') throw new Error('IPC')
    return path !== '/busy.md'
  }
  await opening.openPath('/busy.md')
  await opening.openRecent('/error.md')
  await opening.openPath('/ok.md')
  expect(errors).toHaveLength(1)
  expect(loaded).toEqual(['/ok.md'])
})

test('浏览器跳过壳绑定，但仍校验会话、基线、修订和保存状态', async () => {
  for (const change of [{ sessionId: 2 }, { baselineId: 1 }, { revision: 1 }, { saving: true }]) {
    const { calls, loaded, set, opening } = fixture('browser')
    const leaving = opening.closeFile()
    set(change)
    await leaving
    expect(calls).toEqual([])
    expect(loaded).toEqual([])
  }
})

test('较新的打开先完成时，迟到的最近文件不能换绑或回写', async () => {
  const { io, opening, loaded, calls } = fixture()
  const gate = Promise.withResolvers<ReadResult>()
  const read = io.read
  io.read = path => path === '/slow.md' ? gate.promise : read(path)
  const slow = opening.openRecent('/slow.md')
  await opening.openPath('/next.md')
  gate.resolve(await read('/slow.md'))
  await slow
  expect(calls).toEqual([['/next.md', false]])
  expect(loaded).toEqual(['/next.md'])
})

test('连续选择只打开一个对话框，释放后旧结果不能提交', async () => {
  const { io, opening, loaded, calls } = fixture()
  const gate = Promise.withResolvers<ReadResult>()
  let picks = 0
  io.pickAndRead = () => { picks++; return gate.promise }
  const first = opening.openFromShellOrDialog()
  await opening.openFromShellOrDialog()
  opening.dispose()
  gate.resolve(await io.read('/b.md'))
  await first
  expect(picks).toBe(1)
  expect(calls).toEqual([])
  expect(loaded).toEqual([])
})
