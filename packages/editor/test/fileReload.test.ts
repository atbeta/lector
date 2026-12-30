import { expect, test } from 'bun:test'
import type { ReadResult } from '@lector/shell-web'
import type { FileState } from '../src/documentFile.ts'
import { createFileReload } from '../src/fileReload.ts'

const path = '/a.md'
const change = (mtime_ms: number) => ({ path, mtime_ms })
const disk = (mtime: number): ReadResult => ({ ...change(mtime), content: 'v' + mtime, byte_len: 2 })

function fixture() {
  let version: FileState = {
    sessionId: 1, baselineId: 0, revision: 0, path, mtimeMs: 1,
    dirty: false, saving: false, canRecover: true,
  }
  const reads: Array<PromiseWithResolvers<ReadResult>> = []
  const events: string[] = []
  let pending: Promise<void> | null = null
  const reload = createFileReload({
    state: () => version,
    io: {
      read() {
        const gate = Promise.withResolvers<ReadResult>()
        reads.push(gate)
        return gate.promise
      },
    },
    loadSession: (_path, content) => events.push('load ' + content),
    discard: () => events.push('discard'),
    pendingOpen: () => pending,
    cancelOpen: () => { pending = null },
    showExternalChangeBar: mtime => events.push('bar ' + mtime),
    notify: () => events.push('toast'),
  })
  return {
    ...reload, reads, events,
    set(change: Partial<FileState>) { version = { ...version, ...change } },
    waitForOpen() {
      const gate = Promise.withResolvers<void>()
      pending = gate.promise
      return () => { pending = null; gate.resolve() }
    },
  }
}

test('其他路径、自身写盘和过期通知不触发读取，本地有改动只显示提示', async () => {
  const { set, onFileChanged, reads, events } = fixture()
  await onFileChanged({ path: '/other.md', mtime_ms: 2 })
  await onFileChanged(change(1))
  set({ saving: true })
  await onFileChanged(change(2))
  set({ saving: false, dirty: true })
  await onFileChanged(change(3))
  expect(reads).toHaveLength(0)
  expect(events).toEqual(['bar 3'])
})

test('高版本通知取代低版本，重复和乱序事件不发起额外读取', async () => {
  const { onFileChanged, reads, events } = fixture()
  const jobs = [2, 4, 4, 3].map(mtime => onFileChanged(change(mtime)))
  expect(reads).toHaveLength(2)
  reads[1]!.resolve(disk(4))
  await jobs[1]
  reads[0]!.resolve(disk(2))
  await Promise.all(jobs)
  expect(events).toEqual(['load v4', 'toast'])
})

test('取消打开后重新检查原文档，期间输入时只提示最新磁盘版本', async () => {
  const { waitForOpen, onFileChanged, set, reads, events } = fixture()
  const finish = waitForOpen()
  const first = onFileChanged(change(2))
  const latest = onFileChanged(change(3))
  set({ revision: 1, dirty: true })
  finish()
  await Promise.all([first, latest])
  expect(reads).toHaveLength(0)
  expect(events).toEqual(['bar 3'])
})

test('等待换绑时重开同路径或控制器释放，排队中的磁盘通知失效', async () => {
  for (const reason of ['reopen', 'dispose']) {
    const { waitForOpen, onFileChanged, set, cancel, reads, events } = fixture()
    const finish = waitForOpen()
    const job = onFileChanged(change(2))
    if (reason === 'reopen') set({ sessionId: 2 })
    else cancel()
    finish()
    await job
    expect(reads).toHaveLength(0)
    expect(events).toEqual([])
  }
})

test('手动重载等待读盘时继续输入，不能丢弃草稿或替换正文', async () => {
  const { reloadFromDisk, set, reads, events } = fixture()
  const pending = reloadFromDisk()
  set({ revision: 1, dirty: true })
  reads[0]!.resolve(disk(2))
  await pending
  expect(events).toEqual(['bar 2'])
})

test('读取失败后允许同版本重试，旧失败不打扰新基线', async () => {
  const { onFileChanged, set, reads, events } = fixture()
  const first = onFileChanged(change(2))
  reads[0]!.reject(new Error('read failed'))
  await first
  const retry = onFileChanged(change(2))
  set({ baselineId: 1 })
  reads[1]!.reject(new Error('stale'))
  await retry
  expect(events).toEqual(['toast'])
})
