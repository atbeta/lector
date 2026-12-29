import { expect, test } from 'bun:test'
import { createSourceDocument } from '@lector/core'
import { createFileDocument, sameBaseline, sameFileVersion, type FileState } from '../src/documentFile.ts'
import { createDocumentSession, documentVersion, resetSession } from '../src/documentSession.ts'
import { createDocumentSave } from '../src/documentSave.ts'

function fixture() {
  const session = createDocumentSession()
  const statuses: FileState[] = []
  let text = ''
  let captures = 0
  let drafts = 0
  let large = false
  const doc = createFileDocument({
    session,
    loadSession(path, raw, mtimeMs = 0) {
      const source = createSourceDocument(path, raw, mtimeMs)
      resetSession(session, source)
      text = source.text
    },
    resetDocument: () => resetSession(session, null),
    captureSave() {
      captures++
      return { ...documentVersion(session), text }
    },
    onSaved(snapshot) { session.dirty = text !== snapshot.text },
    onStatus() { statuses.push(doc.state()) },
    canRecover: () => !large,
    draftText() { drafts++; return text },
    restoreDraft: () => false,
    onContentChange: () => () => {},
  })
  doc.loadSession('/test.md', '\uFEFFdisk\r\n', 1)
  return {
    doc, statuses,
    edit(next: string) { text = next; session.dirty = true; session.revision++ },
    counts: () => [captures, drafts],
    useLarge: () => { large = true },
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
  const { doc, edit, useLarge, counts } = fixture()
  edit('next\n')
  const draft = doc.captureDraft()
  expect(draft).toBe('\uFEFFnext\r\n')
  expect(counts()).toEqual([0, 1])
  expect(doc.captureSave()!.content).toBe(draft!)
  useLarge()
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
