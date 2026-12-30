import { expect, test } from 'bun:test'
import { t } from '../src/i18n.ts'
import { createRecentFiles } from '../src/recentFiles.ts'

function fixture() {
  const reads: PromiseWithResolvers<string[]>[] = []
  const clears: PromiseWithResolvers<void>[] = []
  const views: string[][] = []
  const messages: string[] = []
  let hasDocument = false
  const recent = createRecentFiles({
    io: {
      recentList() {
        const gate = Promise.withResolvers<string[]>()
        reads.push(gate)
        return gate.promise
      },
      recentClear() {
        const gate = Promise.withResolvers<void>()
        clears.push(gate)
        return gate.promise
      },
    },
    hasDocument: () => hasDocument,
    showEmpty: paths => views.push([...paths]),
    notify: message => messages.push(message),
  })
  return {
    ...recent, reads, clears, views, messages,
    openDocument() { hasDocument = true; recent.invalidate() },
    closeDocument() { hasDocument = false; recent.renderEmptyState() },
  }
}

test('先显示空态，后一次读取优先，刷新失败保留前三个完整路径', async () => {
  const { renderEmptyState, views, reads } = fixture()
  renderEmptyState()
  expect(views).toEqual([[]])
  renderEmptyState()
  const paths = ['/a/a.md', '/b/a.md', '/c.md']
  reads[1]!.resolve([...paths, '/d.md'])
  await reads[1]!.promise
  reads[0]!.resolve(['/stale.md'])
  await reads[0]!.promise
  renderEmptyState()
  reads[2]!.reject(new Error('offline'))
  await Promise.resolve()
  expect(views).toEqual([[], [], paths, paths])
})

test('清空使之前的读取失效，重绘和重复点击不会追加请求', async () => {
  const { renderEmptyState, views, reads, clear, clears, messages } = fixture()
  renderEmptyState()
  reads[0]!.resolve(['/a.md'])
  await reads[0]!.promise
  renderEmptyState()
  const done = clear()
  renderEmptyState()
  void clear()
  expect(clears).toHaveLength(1)
  expect(reads).toHaveLength(2)
  clears[0]!.resolve()
  await done
  reads[1]!.resolve(['/stale.md'])
  await reads[1]!.promise
  expect(views.at(-1)).toEqual([])
  expect(messages).toEqual([t('recentCleared')])
})

test('清空失败不移除入口，重试成功才更新缓存并提示', async () => {
  const { renderEmptyState, views, reads, clear, clears, messages } = fixture()
  renderEmptyState()
  reads[0]!.resolve(['/a.md'])
  await reads[0]!.promise
  const first = clear()
  clears[0]!.reject(new Error('offline'))
  await first
  expect(views.at(-1)).toEqual(['/a.md'])
  expect(messages).toEqual([t('recentClearFailed')])
  const retry = clear()
  clears[1]!.resolve()
  await retry
  expect(views.at(-1)).toEqual([])
  expect(messages).toEqual([t('recentClearFailed'), t('recentCleared')])
})

test('打开文档后完成清空不覆盖正文，返回空态时不闪现已清掉的缓存', async () => {
  const f = fixture()
  f.renderEmptyState()
  f.reads[0]!.resolve(['/a.md'])
  await f.reads[0]!.promise
  const pending = f.clear()
  f.openDocument()
  f.clears[0]!.resolve()
  await pending
  f.renderEmptyState()
  expect(f.views).toEqual([[], ['/a.md']])
  expect(f.messages).toEqual([])
  f.closeDocument()
  expect(f.views.at(-1)).toEqual([])
  expect(f.reads).toHaveLength(2)
})

test('清空未结束时打开又关闭文件，结束后读取新会话的最近记录', async () => {
  const f = fixture()
  f.renderEmptyState()
  const pending = f.clear()
  f.openDocument()
  f.closeDocument()
  expect(f.reads).toHaveLength(1)
  f.clears[0]!.resolve()
  await pending
  f.reads[1]!.resolve(['/new.md'])
  await f.reads[1]!.promise
  expect(f.views.at(-1)).toEqual(['/new.md'])
  expect(f.messages).toEqual([])
})

test('进入加载态使读取失效，释放窗口后旧清空回执和新请求都无效', async () => {
  const f = fixture()
  f.renderEmptyState()
  f.invalidate()
  f.reads[0]!.resolve(['/stale.md'])
  await f.reads[0]!.promise
  expect(f.views).toEqual([[]])
  f.renderEmptyState()
  const pending = f.clear()
  f.dispose()
  f.clears[0]!.resolve()
  await pending
  f.renderEmptyState()
  await f.clear()
  expect(f.views).toEqual([[], []])
  expect(f.messages).toEqual([])
  expect(f.clears).toHaveLength(1)
  expect(f.reads).toHaveLength(2)
})
