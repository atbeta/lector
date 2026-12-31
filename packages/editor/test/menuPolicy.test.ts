import { expect, test } from 'bun:test'
import { createSourceDocument, parseBlocks } from '@lector/core'
import { createDocumentSession, resetSession } from '../src/documentSession.ts'
import { captureMenuTarget, protectMenu } from '../src/menuPolicy.ts'
import type { ContextMenuItem } from '../src/contextMenu.ts'
import type { ViewMode } from '../src/viewMode.ts'

test('阅读档只保留非正文操作和任务勾选，清掉首项分隔线，不改原菜单', () => {
  const items: ContextMenuItem[] = [
    { label: 'edit', mutates: true },
    { label: 'task', mutates: 'task', separatorBefore: true },
    { label: 'copy', separatorBefore: true },
  ]
  const read = protectMenu(items, () => 'read', () => true)
  expect(read.map(i => i.label)).toEqual(['task', 'copy'])
  expect(read.map(i => i.separatorBefore)).toEqual([false, true])
  expect(items[1]!.separatorBefore).toBe(true)
  for (const mode of ['edit', 'source'] as const) {
    expect(protectMenu(items, () => mode, () => true)).toEqual(items)
  }
})

test('禁用项、已经失效的目标和切到阅读档的旧编辑项，即使直接调用也不执行', () => {
  let mode: ViewMode = 'edit'
  let valid = true
  const log: string[] = []
  const items = protectMenu([
    { mutates: true, run: () => log.push('edit') },
    { disabled: true, run: () => log.push('disabled') },
    { run: () => log.push('copy') },
  ], () => mode, () => valid)
  mode = 'read'
  for (const item of items) item.run?.()
  expect(log).toEqual(['copy'])
  mode = 'edit'
  valid = false
  for (const item of items) item.run?.()
  expect(log).toEqual(['copy'])
  valid = true
  items[0]!.run?.()
  expect(log).toEqual(['copy', 'edit'])
})

function fixture() {
  const session = createDocumentSession()
  const source = createSourceDocument('/doc/a.md', 'one\n\ntwo', 1)
  resetSession(session, source)
  session.blocks = parseBlocks(source.text)
  let mode: ViewMode = 'edit'
  const editor = { getSession: () => session, getViewMode: () => mode }
  const block = session.blocks[0]!
  const current = captureMenuTarget({ kind: 'block', block, preview: null, selection: '' }, editor)
  return { current, editor, session, source, setMode(value: ViewMode) { mode = value } }
}

test('其他块修改和普通保存不影响目标，原块被更新或同 id 替换时失效', () => {
  const { current, session, source } = fixture()
  session.blocks[2]!.raw = 'changed'
  session.revision++
  session.source = { ...source, mtimeMs: 2 }
  expect(current()).toBe(true)
  session.blocks[0]!.raw = 'new'
  expect(current()).toBe(false)
  session.blocks[0] = { ...session.blocks[0]!, raw: 'one' }
  expect(current()).toBe(false)
})

test('文件菜单跨档位有效，另存为和同路径重开后都失效', () => {
  const { editor, session, source, current, setMode } = fixture()
  const file = captureMenuTarget({ kind: 'titlebar' }, editor)
  setMode('read')
  expect(current()).toBe(false)
  expect(file()).toBe(true)
  session.source = { ...source, path: '/doc/b.md' }
  expect(file()).toBe(false)
  resetSession(session, source)
  expect(file()).toBe(false)
})
