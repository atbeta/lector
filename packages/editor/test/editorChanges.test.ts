import { expect, test } from 'bun:test'
import { createDocumentSession, resetSession } from '../src/documentSession.ts'
import { createEditorChanges, type EditorViewObserver } from '../src/editorChanges.ts'

function fixture() {
  const session = createDocumentSession()
  const events: string[] = []
  let dirty = false
  const changes = createEditorChanges({
    session,
    isDirty: () => dirty,
    setDirtyIndicator: value => events.push('indicator ' + value),
  })
  function observe(handlers: Partial<EditorViewObserver>) {
    return changes.subscribeView({
      onModeChange() {}, onDirty() {}, onStatus() {}, refreshOutline() {}, resetOutline() {},
      renderOutline() {}, restoreReadingPosition() {}, scheduleRecordPosition() {},
      ...handlers,
    })
  }
  return { ...changes, session, events, observe, setDirty(value: boolean) { dirty = value } }
}

test('段落输入跳过大纲，标题输入和结构修改刷新大纲，回调读取本轮脏状态', () => {
  const f = fixture()
  f.observe({
    refreshOutline: () => f.events.push('outline ' + f.session.dirty),
    onDirty: () => f.events.push('dirty ' + f.session.dirty),
  })
  f.onContentChange(() => f.events.push('content ' + f.session.revision))
  f.setDirty(true)
  f.markDirty('paragraph')
  f.markDirty('heading')
  f.setDirty(false)
  f.markDirty()
  expect(f.events).toEqual([
    'indicator true', 'content 1', 'dirty true',
    'indicator true', 'outline true', 'content 2', 'dirty true',
    'indicator false', 'outline false', 'content 3', 'dirty false',
  ])
})

test('只刷新视图不触发草稿，写盘回执通知草稿但不增加正文修订号', () => {
  const f = fixture()
  f.observe({ onStatus: () => f.events.push('status') })
  f.onContentChange(() => f.events.push('content'))
  f.refreshDirty()
  f.notifyView('onStatus')
  f.refreshDirty('save')
  expect(f.events).toEqual(['indicator false', 'status', 'indicator false', 'content'])
  expect(f.session.revision).toBe(0)
})

test('回调重开文档后不向后续订阅者发布旧会话的事件', () => {
  const f = fixture()
  f.observe({ refreshOutline() { resetSession(f.session, null) } })
  f.observe({
    refreshOutline: () => f.events.push('outline'),
    onDirty: () => f.events.push('dirty'),
  })
  f.onContentChange(() => f.events.push('content'))
  f.markDirty()
  expect(f.events).toEqual(['indicator false'])
  expect(f.session.revision).toBe(0)
})

test('草稿订阅者同步提交保存时，后续订阅者只收到最新结果', () => {
  const f = fixture()
  const stop = f.onContentChange(() => {
    stop()
    f.setDirty(false)
    f.refreshDirty('save')
  })
  f.onContentChange(() => f.events.push('content ' + f.session.dirty))
  f.observe({ onDirty: () => f.events.push('dirty ' + f.session.dirty) })
  f.setDirty(true)
  f.markDirty()
  expect(f.events).toEqual(['indicator true', 'indicator false', 'content false', 'dirty false'])
  expect(f.session.revision).toBe(1)
})

test('脏状态回调继续编辑后，后续视图不重复处理新版本', () => {
  const f = fixture()
  const stop = f.observe({ onDirty() { stop(); f.markDirty() } })
  f.observe({ onDirty: () => f.events.push('dirty ' + f.session.revision) })
  f.markDirty()
  expect(f.events).toEqual(['indicator false', 'indicator false', 'dirty 2'])
})

test('通知中退订立即生效，新订阅从下轮开始', () => {
  const f = fixture()
  const first = f.onContentChange(() => {
    first()
    second()
    f.onContentChange(() => f.events.push('new'))
  })
  const second = f.onContentChange(() => f.events.push('old'))
  f.markDirty()
  f.markDirty()
  expect(f.events).toEqual(['indicator false', 'indicator false', 'new'])
})
