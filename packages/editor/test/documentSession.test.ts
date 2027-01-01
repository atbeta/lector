import { expect, test } from 'bun:test'
import { createSourceDocument, parseBlocks } from '@lector/core'
import {
  createDocumentSession, documentVersion, resetSession, sameVersion,
} from '../src/documentSession.ts'
import { acceptSave } from '../src/saveSnapshot.ts'
import { rebaseBlocks } from '../src/blockBaseline.ts'

function opened() {
  const session = createDocumentSession()
  resetSession(session, createSourceDocument('/test.md', '\uFEFFa\r\n', 1))
  session.blocks = parseBlocks('a\n')
  return session
}

test('同路径重开和关闭都使旧回执失效，不能改动新会话的保存状态', () => {
  const s = opened()
  const snapshot = { ...documentVersion(s), text: 'stale' }
  s.saving = true
  resetSession(s, createSourceDocument('/test.md', 'new', 2))
  expect(s.saving).toBe(false)
  expect(sameVersion(s, snapshot)).toBe(false)
  expect(acceptSave(s, snapshot, '/test.md', 3)).toBe(false)
  expect(s.source?.text).toBe('new')
  expect(s.source?.mtimeMs).toBe(2)
  expect(s.savedAt).toBeNull()
  resetSession(s, null)
  expect(acceptSave(s, snapshot, '/test.md', 3)).toBe(false)
  expect(s.source).toBeNull()
})

test('写入的版本与当前正文分开，另存为保留 BOM 和换行元数据', () => {
  const s = opened()
  const first = s.blocks[0]!
  first.raw = 'b'
  s.revision++
  const snapshot = {
    ...documentVersion(s),
    text: 'b\n',
    originals: new Map(s.blocks.map(b => [b.id, b.raw])),
  }
  first.raw = 'c'
  s.revision++
  expect(acceptSave(s, snapshot, '/next.md', 2)).toBe(true)
  rebaseBlocks(s, snapshot)
  expect(s.originals.get(first.id)).toBe('b')
  expect(first.dirty).toBe(true)
  expect(s.structuralDirty).toBe(false)
  expect(s.source).toEqual(createSourceDocument('/next.md', '\uFEFFb\r\n', 2))
  expect(s.savedRevision).toBe(1)
  expect(s.revision).toBe(2)
  expect(acceptSave(s, { ...snapshot, revision: 0 }, '/test.md', 1)).toBe(false)
})

test('保存中删除块或切档，不能只按剩余块的 dirty 判断', () => {
  const s = opened()
  const snapshot = { ...documentVersion(s), text: 'a\n' }
  s.revision++
  s.blocks = parseBlocks('')
  rebaseBlocks(s, snapshot)
  expect(s.structuralDirty).toBe(true)
  s.blocks = parseBlocks(snapshot.text)
  rebaseBlocks(s, snapshot)
  expect(s.structuralDirty).toBe(false)
})

test('保存中重排块，id 相同也要保留结构修改', () => {
  const s = opened()
  const snapshot = {
    ...documentVersion(s),
    text: 'a\n',
    originals: new Map(s.blocks.map(b => [b.id, b.raw])),
  }
  s.blocks.reverse()
  s.revision++
  rebaseBlocks(s, snapshot)
  expect(s.structuralDirty).toBe(true)
})
