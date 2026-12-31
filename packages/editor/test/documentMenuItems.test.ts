import { expect, test } from 'bun:test'
import { parseBlocks } from '@lector/core'
import type { MenuCommands } from '../src/documentMenuCommands.ts'
import { documentMenuItems, fileMenuItems } from '../src/documentMenuItems.ts'
import { protectMenu } from '../src/menuPolicy.ts'
import { t } from '../src/i18n.ts'

function fixture() {
  const events: string[] = []
  const log = (event: string) => { events.push(event) }
  const commands: MenuCommands = {
    async copy(text) { log(text); return true },
    async copyAll() { log('all'); return true },
    async copyHtml() { log('html'); return true },
    async cutBlock() { log('cut') },
    editorCommand(_el, cmd) { log('editor ' + cmd) },
    fieldCommand(_el, cmd) { log('field ' + cmd) },
    openLink: href => log('open ' + href),
    selectAllText: () => log('select'),
    find: () => log('find'),
    toggleTask: (block, index, checked) => log([block.id, index, checked].join(' ')),
    editTable: block => log('table ' + block.id),
    deleteBlock: id => log('delete ' + id),
    insertBefore: id => log('before ' + id),
    insertAfter: id => log('after ' + id),
    insertMermaid: id => log('mermaid ' + id),
    insertImageAfter: id => log('image ' + id),
    insertImageAtCaret: () => log('image'),
    async openDefaultApp() { log('app') },
    async reveal() { log('reveal') },
    async close() { log('close') },
    async exportPdf() { log('pdf') },
    setSoftBreaks: keep => log('keep ' + keep),
  }
  return { commands, events }
}

test('表格菜单先复制选区，阅读档不留编辑、剪切、删除和插入命令', () => {
  const { commands, events } = fixture()
  const block = parseBlocks('| A | B |\n|---|---|\n| a | b |')[0]!
  const items = documentMenuItems({ kind: 'block', block, selection: 'A', preview: null }, commands, true)
  expect(items[0]!.label).toBe(t('menuCopySelection'))
  expect(items[1]!.label).toBe(t('menuEditTable'))
  expect(items[1]!.separatorBefore).toBe(true)
  const read = protectMenu(items, () => 'read', () => true)
  expect(read.map(i => i.label)).toEqual([t('menuCopySelection'), t('menuCopyBlock'), t('menuCopyText')])
  expect(events).toEqual([])
  for (const item of read) item.run?.()
  expect(events).toEqual(['A', block.raw, 'A'])
})

test('无预览时纯文本回退到块原文，结构操作逐项传入同一块 id', () => {
  const { commands, events } = fixture()
  const block = parseBlocks('**text**')[0]!
  const items = documentMenuItems({ kind: 'block', block, selection: '', preview: null }, commands, true)
  for (const item of items) item.run?.()
  expect(events).toEqual([block.raw, block.raw, 'cut', 'delete ' + block.id, 'before ' + block.id,
    'after ' + block.id, 'mermaid ' + block.id, 'image ' + block.id])
  expect(items.filter(i => i.danger).map(i => i.label)).toEqual([t('menuDeleteBlock')])
})

test('阅读档允许切换目标任务，索引和切换方向均来自右键命中结果', () => {
  const { commands, events } = fixture()
  const block = parseBlocks('- [ ] a\n- [x] a')[0]!
  const items = documentMenuItems({ kind: 'task', block, checked: true, index: 1 }, commands, false)
  const read = protectMenu(items, () => 'read', () => true)
  expect(read[0]!.label).toBe(t('menuUncheck'))
  read[0]!.run?.()
  expect(events).toEqual([block.id + ' 1 false'])
})

test('无可用锚点时禁止插段，阅读档留白菜单保留查找和软换行开关', () => {
  const { commands, events } = fixture()
  const items = documentMenuItems({ kind: 'blankArea', block: null, selection: '' }, commands, false)
  expect(items[0]!.disabled).toBe(true)
  const read = protectMenu(items, () => 'read', () => true)
  expect(read[0]!.separatorBefore).toBe(false)
  for (const item of read) item.run?.()
  expect(events).toEqual(['all', 'find', 'select', 'keep true'])
})

test('文件菜单显示当前应用和下一步软换行动作，只在有文档时显示关闭', () => {
  const { commands, events } = fixture()
  const items = fileMenuItems('/a.md', 'app label', true, true, commands)
  expect(items[0]!.label).toBe('app label')
  expect(items[2]!.label).toBe(t('menuCollapseSoftBreaks'))
  for (const item of items) item.run?.()
  expect(events).toEqual(['app', 'pdf', 'keep false', 'reveal', '/a.md', 'close'])
  expect(fileMenuItems('/b.md', 'app', false, false, commands).some(i => i.label === t('menuCloseFile'))).toBe(false)
})

test('不安全链接禁止打开，仍然允许复制原地址', () => {
  const { commands, events } = fixture()
  const href = 'javascript:noop()'
  const items = documentMenuItems({ kind: 'link', href, preview: null }, commands, true)
  expect(items[0]!.disabled).toBe(true)
  for (const item of items) item.run?.()
  expect(events).toEqual([href])
})
