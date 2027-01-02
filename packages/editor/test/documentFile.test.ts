import { expect, test } from 'bun:test'
import { createSourceDocument } from '@lector/core'
import { createFileDocument, sameBaseline, sameFileVersion, type FileState } from '../src/documentFile.ts'
import { createDocumentSession, resetSession } from '../src/documentSession.ts'
import { createDocumentSave } from '../src/documentSave.ts'
import type { SurfaceKind } from '../src/documentSurface.ts'

function fixture(hooks: {
  finalize?(): void
  captured?(): void
  marked?(): void
  saved?(): void
  status?(state: FileState): void
  restored?(): void
} = {}) {
  const session = createDocumentSession()
  const statuses: FileState[] = []
  let text = ''
  let captures = 0
  let drafts = 0
  let kind: SurfaceKind = 'blocks'
  const calls: string[] = []
  const doc = createFileDocument({
    session,
    loadSession(path, raw, mtimeMs = 0) {
      const source = createSourceDocument(path, raw, mtimeMs)
      resetSession(session, source)
      text = source.text
    },
    resetDocument: () => resetSession(session, null),
    surface: () => ({
      kind,
      captureSave(version) {
        captures++
        calls.push('capture ' + kind)
        const snapshot = { ...version, text }
        hooks.captured?.()
        return snapshot
      },
      markSaved(snapshot) {
        calls.push('saved ' + kind)
        session.dirty = text !== snapshot.text
        hooks.marked?.()
      },
      saveText() { drafts++; return text },
      restoreWhole(raw) {
        text = raw
        session.revision++
        session.dirty = raw !== session.source?.text
        hooks.restored?.()
        return true
      },
    }),
    finalizeFocused() {
      calls.push('finalize')
      hooks.finalize?.()
    },
    onSaved(changed) {
      if (changed) calls.push('path')
      hooks.saved?.()
    },
    onStatus() {
      const state = doc.state()
      statuses.push(state)
      hooks.status?.(state)
    },
    onContentChange: () => () => {},
  })
  doc.loadSession('/test.md', '\uFEFFdisk\r\n', 1)
  return {
    doc, statuses, calls,
    edit(next: string) { text = next; session.dirty = true; session.revision++ },
    counts: () => [captures, drafts],
    switchTo: (next: SurfaceKind) => { kind = next },
  }
}

test('文件状态是独立的值快照，正文修订与磁盘基线分别比较', () => {
  const { doc, edit, counts } = fixture()
  const initial = doc.state()
  expect(initial).not.toHaveProperty('source')
  expect(initial).not.toHaveProperty('blocks')
  edit('new')
  const edited = doc.state()
  expect(initial.dirty).toBe(false)
  expect(sameBaseline(initial, edited)).toBe(true)
  expect(sameFileVersion(initial, edited)).toBe(false)
  doc.acceptDiskMtime(2)
  expect(edited.mtimeMs).toBe(1)
  expect(sameBaseline(edited, doc.state())).toBe(false)
  expect(doc.state().revision).toBe(edited.revision)
  expect(counts()).toEqual([0, 0])
})

test('草稿与保存编码一致，读草稿不触发存盘准备，大文件不取草稿正文', () => {
  const { doc, edit, switchTo, counts } = fixture()
  edit('next\n')
  const draft = doc.captureDraft()
  expect(draft).toBe('\uFEFFnext\r\n')
  expect(counts()).toEqual([0, 1])
  expect(doc.captureSave()!.content).toBe(draft!)
  switchTo('large')
  expect(doc.state().canRecover).toBe(false)
  expect(doc.captureDraft()).toBeNull()
  expect(counts()).toEqual([1, 1])
  doc.resetDocument()
  expect(doc.captureSave()).toBeNull()
  expect(doc.captureDraft()).toBeNull()
})

test('旧回执可推进已写版本但不清除后续输入，也不能重复提交', () => {
  const { doc, edit } = fixture()
  edit('sent')
  const write = doc.captureSave()!
  edit('later')
  expect(write.commit('/other.md', 2)).toBe('dirty')
  expect(write.commit('/wrong.md', 3)).toBe('stale')
  expect(doc.state()).toMatchObject({ path: '/other.md', mtimeMs: 2, dirty: true })
  expect(doc.captureDraft()).toBe('\uFEFFlater')
})

test('同路径重开后旧操作不能清掉新会话的保存中状态', () => {
  const { doc, statuses } = fixture()
  const old = doc.captureSave()!
  doc.loadSession('/test.md', 'new', 1)
  const active = doc.captureSave()!
  active.setSaving(true)
  old.setSaving(false)
  expect(old.commit('/wrong.md', 4)).toBe('stale')
  expect(doc.state().saving).toBe(true)
  expect(statuses).toHaveLength(1)
  expect(active.commit('/test.md', 1)).toBe('clean')
  active.setSaving(false)
  expect(doc.state().saving).toBe(false)
})

test('换绑结束后才取保存快照，保存状态结束时已提交新的磁盘基线', async () => {
  const { doc, edit, statuses, counts } = fixture()
  const gate = Promise.withResolvers<void>()
  let pending: Promise<void> | null = gate.promise
  const writes: string[] = []
  const { persistToDisk } = createDocumentSave({
    doc, pendingBinding: () => pending,
    io: {
      detectEnv: () => 'shell', pickSavePath: async () => null,
      save: async (_path, content) => {
        writes.push(content)
        return { ok: true, current_mtime_ms: 8 }
      },
    },
    reloadFromDisk: async () => {},
    onSaved: () => {},
  })
  edit('before')
  const saving = persistToDisk()
  expect(counts()).toEqual([0, 0])
  edit('after\n')
  pending = null
  gate.resolve()
  expect(await saving).toBe(true)
  expect(writes).toEqual(['\uFEFFafter\r\n'])
  expect(statuses.map(s => [s.saving, s.dirty, s.mtimeMs])).toEqual([[true, true, 1], [false, false, 8]])
})

test('取快照时才结算聚焦块，保存回执交给切档后的承载', () => {
  const { doc, calls, edit, switchTo } = fixture()
  edit('sent')
  doc.captureDraft()
  expect(calls).toEqual([])
  const first = doc.captureSave()!
  switchTo('source')
  edit('later')
  expect(first.commit('/new.md', 2)).toBe('dirty')
  const second = doc.captureSave()!
  switchTo('blocks')
  expect(second.commit('/new.md', 3)).toBe('clean')
  expect(calls).toEqual(['finalize', 'capture blocks', 'saved source', 'path', 'capture source', 'saved blocks'])
})

test('结算期间切档继续输入，取切档后的正文和修订号，回执只认本次基线', () => {
  const { doc, calls, switchTo, edit } = fixture({
    finalize() {
      switchTo('source')
      edit('已切档\n')
    },
  })
  const write = doc.captureSave()!
  expect(write.content).toBe('\uFEFF已切档\r\n')
  expect(calls).toEqual(['finalize', 'capture source'])
  doc.acceptDiskMtime(1)
  expect(write.commit('/other.md', 2)).toBe('stale')
  expect(doc.state()).toMatchObject({ path: '/test.md', mtimeMs: 1, revision: 1, dirty: true })
  expect(calls).toEqual(['finalize', 'capture source'])
})

test('冲突重试复用快照，每次只发布一对保存状态，写盘期间不采纳外部基线', () => {
  const { doc, statuses } = fixture()
  const write = doc.captureSave()!
  write.setSaving(true)
  write.setSaving(true)
  doc.acceptDiskMtime(99)
  expect(doc.state().mtimeMs).toBe(1)
  write.setSaving(false)
  write.setSaving(false)
  write.setSaving(true)
  expect(write.commit('/test.md', 2)).toBe('clean')
  write.setSaving(false)
  expect(statuses.map(s => [s.saving, s.mtimeMs])).toEqual([[true, 1], [false, 1], [true, 1], [false, 2]])
})

test('结算焦点时重开同路径或采纳外部版本，放弃本次保存', () => {
  const reopened = fixture({ finalize: () => reopened.doc.loadSession('/test.md', 'new', 1) })
  expect(reopened.doc.captureSave()).toBeNull()
  expect(reopened.doc.captureDraft()).toBe('new')
  const updated = fixture({ finalize: () => updated.doc.acceptDiskMtime(2) })
  expect(updated.doc.captureSave()).toBeNull()
  expect(updated.doc.state().mtimeMs).toBe(2)
})

test('保存完成通知中重开文档，旧回执不能让文件层继续切换新会话的路径', () => {
  const { doc } = fixture({ saved: () => doc.loadSession('/next.md', '新文档', 3) })
  const snapshot = doc.captureSave()!
  snapshot.setSaving(true)
  expect(snapshot.commit('/other.md', 2)).toBe('stale')
  snapshot.setSaving(false)
  expect(doc.state()).toMatchObject({ path: '/next.md', mtimeMs: 3, saving: false, dirty: false })
  expect(doc.captureDraft()).toBe('新文档')
})

test('同一会话内旧的保存状态通知不能覆盖另一笔写盘', () => {
  const { doc, statuses } = fixture()
  const first = doc.captureSave()!
  first.setSaving(true)
  expect(first.commit('/test.md', 2)).toBe('clean')
  first.setSaving(false)
  const next = doc.captureSave()!
  next.setSaving(true)
  first.setSaving(false)
  expect(doc.state().saving).toBe(true)
  next.setSaving(false)
  first.setSaving(true)
  expect(doc.state().saving).toBe(false)
  expect(statuses.map(s => s.saving)).toEqual([true, false, true, false])
})

test('草稿恢复沿用磁盘编码，不覆盖本地修改，也不写入大文件或空会话', () => {
  const { doc, switchTo } = fixture()
  expect(doc.restoreDraft('新\n正文')).toBe(true)
  expect(doc.restoreDraft('覆盖')).toBe(false)
  expect(doc.captureSave()!.content).toBe('\uFEFF新\r\n正文')
  doc.loadSession('/mixed.md', '甲\r\n乙\n丙')
  switchTo('source')
  expect(doc.restoreDraft('\uFEFF甲\r\n乙\r\n丙')).toBe(true)
  expect(doc.captureDraft()).toBe('甲\r\n乙\r\n丙')
  doc.loadSession('/large.md', '原文')
  switchTo('large')
  expect(doc.restoreDraft('覆盖')).toBe(false)
  expect(doc.captureSave()!.content).toBe('原文')
  doc.resetDocument()
  switchTo('blocks')
  expect(doc.restoreDraft('覆盖')).toBe(false)
})

test('取正文期间同步重开同路径、继续编辑或变更磁盘基线，不能返回过期写盘请求', () => {
  const reopened = fixture({ captured: () => reopened.doc.loadSession('/test.md', 'new', 1) })
  expect(reopened.doc.captureSave()).toBeNull()
  const changed = fixture({ captured: () => changed.edit('new') })
  expect(changed.doc.captureSave()).toBeNull()
  const updated = fixture({ captured: () => updated.doc.acceptDiskMtime(5) })
  expect(updated.doc.captureSave()).toBeNull()
})

test('承载接收回执时重开同一路径，旧存盘通知不能继续更名或刷新新文档', () => {
  const { doc, calls } = fixture({ marked: () => doc.loadSession('/test.md', '新文档', 4) })
  const write = doc.captureSave()!
  expect(write.commit('/next.md', 2)).toBe('stale')
  expect(calls).toEqual(['finalize', 'capture blocks', 'saved blocks'])
  expect(doc.state()).toMatchObject({ path: '/test.md', mtimeMs: 4, dirty: false })
  expect(doc.captureDraft()).toBe('新文档')
})

test('保存通知同步采纳新磁盘基线，旧回执不能再通知文件层换绑', () => {
  const { doc } = fixture({ saved: () => doc.acceptDiskMtime(10) })
  const write = doc.captureSave()!
  expect(write.commit('/test.md', 2)).toBe('stale')
  expect(doc.state().mtimeMs).toBe(10)
})

test('恢复混合行尾草稿时遵守当前磁盘编码，只有混合行尾文档保留每处分隔符', () => {
  const { doc, switchTo } = fixture()
  const raw = '\uFEFF甲\r\n乙\n丙\r丁'
  for (const kind of ['blocks', 'source'] as const) {
    switchTo(kind)
    for (const [disk, expected] of [
      ['\uFEFF原文\r\n', '\uFEFF甲\r\n乙\r\n丙\r\n丁'],
      ['原文\n', '甲\n乙\n丙\n丁'],
      ['原\r\n文\n', '甲\r\n乙\n丙\r丁'],
    ] as const) {
      doc.loadSession('/a.md', disk, 5)
      const baseline = doc.state()
      expect(doc.restoreDraft(raw)).toBe(true)
      expect(sameBaseline(doc.state(), baseline)).toBe(true)
      expect(doc.captureDraft()).toBe(expected)
      expect(doc.captureSave()!.content).toBe(expected)
    }
  }
})

test('恢复草稿通知期间重开同路径，旧操作不能报告新会话已恢复', () => {
  const { doc } = fixture({ restored: () => doc.loadSession('/test.md', '新正文', 1) })
  expect(doc.restoreDraft('草稿')).toBe(false)
  expect(doc.captureDraft()).toBe('新正文')
  expect(doc.state().dirty).toBe(false)
})

function saveQueue(doc: ReturnType<typeof fixture>['doc']) {
  const writes: [string, number][] = []
  const pending = Promise.withResolvers<void>()
  const { persistToDisk } = createDocumentSave({
    doc, pendingBinding: () => null,
    io: {
      detectEnv: () => 'shell', pickSavePath: async () => null,
      async save(_path, text, mtime) {
        writes.push([text, mtime])
        if (writes.length === 1) await pending.promise
        return { ok: true, current_mtime_ms: 5 }
      },
    },
    reloadFromDisk: async () => {},
    onSaved() {},
  })
  return { persistToDisk, writes, finish: () => pending.resolve() }
}

test('保存状态回调中再次保存也要排队，首笔完成后才取新正文与时间戳', async () => {
  let queued: Promise<boolean> | undefined
  let again = true
  const { doc, edit } = fixture({
    status(state) {
      if (!state.saving || !again) return
      again = false
      edit('后写')
      queued = queue.persistToDisk()
    },
  })
  const queue = saveQueue(doc)
  edit('先写')
  const first = queue.persistToDisk()
  const started = queue.writes.slice()
  queue.finish()
  expect(started).toEqual([['\uFEFF先写', 1]])
  expect(await first).toBe(false)
  expect(await queued).toBe(true)
  expect(queue.writes).toEqual([['\uFEFF先写', 1], ['\uFEFF后写', 5]])
  expect(doc.state()).toMatchObject({ saving: false, dirty: false })
})

test('保存状态开始时重开跳过 IO，结束时再编辑不能报告可以安全关闭', async () => {
  for (const reopen of [true, false]) {
    const { doc, edit } = fixture({
      status({ saving }) {
        if (saving && reopen) doc.loadSession('/test.md', '新正文', 1)
        if (!saving && !reopen) edit('又改了')
      },
    })
    edit('已改')
    const queue = saveQueue(doc)
    const saving = queue.persistToDisk()
    queue.finish()
    expect(await saving).toBe(false)
    expect(queue.writes.length).toBe(reopen ? 0 : 1)
    expect(doc.state()).toMatchObject({ saving: false, dirty: !reopen })
  }
})

test('保存开始通知抛错也要释放保存状态，下一笔请求仍能写盘', async () => {
  let fail = true
  const { doc, edit } = fixture({
    status({ saving }) {
      if (saving && fail) {
        fail = false
        throw new Error('status failed')
      }
    },
  })
  edit('新正文')
  const queue = saveQueue(doc)
  await expect(queue.persistToDisk()).rejects.toThrow('status failed')
  expect(doc.state()).toMatchObject({ saving: false, dirty: true })
  expect(queue.writes).toEqual([])
  queue.finish()
  expect(await queue.persistToDisk()).toBe(true)
  expect(queue.writes).toEqual([['\uFEFF新正文', 1]])
})
