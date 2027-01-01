import { expect, test } from 'bun:test'
import { createSourceDocument, parseBlocks } from '@lector/core'
import { createDocumentSession, resetSession } from '../src/documentSession.ts'
import { acceptSave, captureBlockSave, captureTextSave } from '../src/saveSnapshot.ts'

function example() {
  const session = createDocumentSession()
  const source = createSourceDocument('/review/old.md', '\uFEFF甲\r\n乙\n丙', 1)
  resetSession(session, source)
  session.blocks = parseBlocks(source.text)
  return session
}

test('按值截取修订号和有序块原文，即使传入完整会话也不会将其展开到快照', () => {
  const session = example()
  const raw = session.source!.text
  const originals: [string, string][] = session.blocks.map(b => [b.id, b.raw])
  const blocks = captureBlockSave(session, session)
  const whole = captureTextSave(session, raw)
  session.blocks[0]!.raw = 'later'
  session.blocks.reverse()
  session.revision++
  session.originals.clear()
  expect(whole).toEqual({ sessionId: 1, revision: 0, text: raw })
  expect(blocks).toEqual({ ...whole, originals: new Map(originals) })
  expect([...blocks.originals!]).toEqual(originals)
  expect(whole).not.toHaveProperty('blocks')
  expect(blocks).not.toHaveProperty('source')
})

test('拒绝不存在的未来修订，不能移动磁盘基线或污染接下来有效的保存', () => {
  const session = example()
  const future = captureTextSave({ sessionId: session.sessionId, revision: 1 }, 'future')
  const source = session.source
  expect(acceptSave(session, future, '/wrong.md', 3)).toBe(false)
  expect(session.source).toBe(source)
  expect(session.baselineId).toBe(0)
  expect(session.savedAt).toBeNull()
  const current = captureBlockSave(session, session)
  expect(acceptSave(session, current, '/new.md', 2)).toBe(true)
  expect(session.source?.path).toBe('/new.md')
  expect(session.baselineId).toBe(1)
})
