import { tableCellMenuItems } from './tableEditor.ts'
import type { ContextMenuItem } from './contextMenu.ts'
import type { MenuCommands, TextCommand } from './documentMenuCommands.ts'
import type { DocumentMenuTarget } from './documentMenuTarget.ts'
import { t, type MessageKey } from './i18n.ts'
import { mod, modShift } from './keys.ts'
import { safeHref } from './htmlSafety.ts'
import { withSelectionActions } from './menuTarget.ts'

type Options = Pick<ContextMenuItem, 'separatorBefore' | 'hint' | 'danger' | 'disabled'>

/** 正文权限是必填参数，不能靠漏写标记来表示阅读档例外。 */
function item(key: MessageKey, mutates: boolean | 'task', run: () => void, options?: Options): ContextMenuItem {
  return { label: t(key), mutates, run, ...options }
}

function textItems(
  target: Extract<DocumentMenuTarget, { kind: 'editor' | 'field' }>, commands: MenuCommands,
): ContextMenuItem[] {
  const editing = target.kind === 'editor'
  const writable = editing || target.writable
  const selected = editing || target.selected
  const run = (command: TextCommand) => () => {
    if (editing) commands.editorCommand(target.element, command)
    else commands.fieldCommand(target.element, command)
  }
  const items = [
    item('menuUndo', editing, run('undo'), { hint: mod('Z'), disabled: !writable }),
    item('menuRedo', editing, run('redo'), { hint: modShift('Z'), disabled: !writable }),
    item('menuCut', editing, run('cut'), { separatorBefore: true, hint: mod('X'), disabled: !writable || !selected }),
    item('menuCopy', false, run('copy'), { hint: mod('C'), disabled: !selected }),
    item('menuPaste', editing, run('paste'), { hint: mod('V'), disabled: !writable }),
    item('menuSelectAll', false, run('selectAll'), { hint: mod('A') }),
  ]
  if (!editing && writable) items.push(...tableCellMenuItems(target.element))
  if (editing) items.push(item('menuInsertImage', true, commands.insertImageAtCaret, { separatorBefore: true }))
  return items
}

function softBreaks(keep: boolean, commands: MenuCommands) {
  return item(keep ? 'menuCollapseSoftBreaks' : 'menuPreserveSoftBreaks', false, () => commands.setSoftBreaks(!keep), { separatorBefore: true })
}

export function fileMenuItems(
  path: string, label: string, canClose: boolean, keep: boolean, commands: MenuCommands,
): ContextMenuItem[] {
  const items: ContextMenuItem[] = [
    { label, run: commands.openDefaultApp },
    item('exportPdfTip', false, commands.exportPdf),
    softBreaks(keep, commands),
    item('menuReveal', false, commands.reveal, { separatorBefore: true }),
    item('menuCopyPath', false, () => commands.copy(path)),
  ]
  if (canClose) items.push(item('menuCloseFile', false, commands.close, { separatorBefore: true }))
  return items
}

/** 菜单只描述动作、顺序和可用性。图片菜单和文件菜单各自有独立的入口。 */
export function documentMenuItems(
  target: Exclude<DocumentMenuTarget, { kind: 'image' | 'titlebar' }>,
  commands: MenuCommands, keep: boolean,
): ContextMenuItem[] {
  function withSelection(text: string, items: ContextMenuItem[]) {
    return withSelectionActions(items, text
      ? [item('menuCopySelection', false, () => commands.copy(text), { hint: mod('C') })] : [])
  }

  switch (target.kind) {
    case 'editor':
    case 'field':
      return textItems(target, commands)
    case 'block': {
      const { block, preview, selection } = target
      const { raw, id } = block
      const plain = selection || preview?.textContent || raw
      const table = block.kind === 'table'
      const items: ContextMenuItem[] = []
      if (table) items.push(item('menuEditTable', true, () => commands.editTable(block, target.cell)))
      items.push(
        item('menuCopyBlock', false, () => commands.copy(raw), { separatorBefore: table }),
        item('menuCopyText', false, () => commands.copy(plain)),
      )
      if (preview) items.push(item('menuCopyHtml', false, () => commands.copyHtml(preview)))
      items.push(
        item('menuCutBlock', true, () => commands.cutBlock(block), { separatorBefore: true }),
        item('menuDeleteBlock', true, () => commands.deleteBlock(id), { danger: true }),
        item('menuInsertBefore', true, () => commands.insertBefore(id), { separatorBefore: true }),
        item('menuInsertAfter', true, () => commands.insertAfter(id)),
        item('menuInsertMermaid', true, () => commands.insertMermaid(id)),
        item('menuInsertImage', true, () => commands.insertImageAfter(id)),
      )
      return withSelection(selection, items)
    }
    case 'blankArea': {
      const { block, selection } = target
      return withSelection(selection, [
        item(block ? 'menuInsertAfter' : 'menuInsertFirst', true,
          () => block && commands.insertAfter(block.id), { disabled: !block }),
        item('menuCopyAll', false, commands.copyAll, { separatorBefore: true }),
        item('findAria', false, commands.find, { hint: mod('F') }),
        item('menuSelectAll', false, commands.selectAllText, { hint: mod('A') }),
        softBreaks(keep, commands),
      ])
    }
    case 'task': {
      const { block, index, checked } = target
      return [
        item(checked ? 'menuUncheck' : 'menuCheck', 'task', () => commands.toggleTask(block, index, !checked)),
        item('menuCopyText', false, () => commands.copy(block.raw), { separatorBefore: true }),
      ]
    }
    case 'link': {
      const { href, preview } = target
      const safe = safeHref(href)
      return [
        item('menuOpenLink', false, () => safe && commands.openLink(safe, preview), { disabled: !safe }),
        item('menuCopyLink', false, () => commands.copy(href)),
      ]
    }
    case 'copySelection':
      return [item('menuCopy', false, () => commands.copy(target.selection), { hint: mod('C') })]
    case 'none':
      return []
  }
}
