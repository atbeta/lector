import type { TablePosition } from './tableEditor.ts'
import type { BlockView } from '@lector/core'
import { readClipboard } from '@lector/shell-web'
import type { DocumentEditor } from './documentEditor.ts'
import type { FileController } from './fileController.ts'
import { fieldWritable, textBox } from './documentMenuTarget.ts'
import { copyText, showToast } from './feedback.ts'
import { t } from './i18n.ts'
import { classifyHref, openHref } from './linkOpen.ts'
import { htmlForClipboard } from './clipboardHtml.ts'
import { getSettings, setSettings } from './settings.ts'

export interface MenuCommandHost {
  editor: Pick<DocumentEditor, 'getSession' | 'capturePaste' | 'allRawText' | 'openFind' | 'operations' | 'undo' | 'redo'>
  files: Pick<FileController, 'openDefaultApp' | 'revealCurrent' | 'closeFile'>
  insertImageAfter(blockId: string, current: () => boolean): void
  insertImageAtCaret(current: () => boolean): void
  contentEl: HTMLElement
  exportPdf(): Promise<void>
}

export type TextCommand = 'undo' | 'redo' | 'cut' | 'copy' | 'paste' | 'selectAll'

function exec(element: HTMLElement, command: TextCommand) {
  try {
    element.focus()
    if (command === 'selectAll' && textBox(element)) element.select()
    else document.execCommand(command)
  } catch {
    showToast(t('codeCopyFailed'))
  }
}

/** 剪贴板可能经壳异步返回。用户已移走选区、关闭对话框或继续输入时不能抢回焦点。 */
async function pasteIntoField(field: HTMLElement) {
  const focus = document.activeElement
  const box = textBox(field) ? field : null
  const value = box ? box.value : field.textContent
  const start = box?.selectionStart
  const end = box?.selectionEnd
  const range = !box && window.getSelection()?.rangeCount ? window.getSelection()?.getRangeAt(0).cloneRange() : null
  const current = () => {
    if (!field.isConnected || !fieldWritable(field)) return false
    if (document.activeElement !== focus && document.activeElement !== field) return false
    if (box) return box.value === value && box.selectionStart === start && box.selectionEnd === end
    const selection = window.getSelection()
    if (!range || !selection?.rangeCount || !field.contains(range.commonAncestorContainer)) return false
    const now = selection.getRangeAt(0)
    return field.textContent === value && now.compareBoundaryPoints(Range.START_TO_START, range) === 0 &&
      now.compareBoundaryPoints(Range.END_TO_END, range) === 0
  }
  try {
    const text = await readClipboard()
    if (!text || !current()) return
    field.focus()
    if (!current()) return
    if (box && start != null && end != null) {
      box.setRangeText(text, start, end, 'end')
      box.dispatchEvent(new Event('input', { bubbles: true }))
    } else document.execCommand('insertText', false, text)
  } catch {
    if (current()) showToast(t('menuPasteFailed'))
  }
}

/** 只选择正文，不能把标题栏和侧栏也选进来。 */
export function selectAllText(contentEl: HTMLElement) {
  const range = document.createRange()
  range.selectNodeContents(contentEl)
  const selection = window.getSelection()
  selection?.removeAllRanges()
  selection?.addRange(range)
}

export function createMenuCommands(host: MenuCommandHost, current: () => boolean) {
  const { editor, files, contentEl } = host
  const copy = (text: string) => copyText(text, t('menuCopied'))

  async function cutBlock(block: BlockView) {
    const copied = await copy(block.raw)
    if (copied && current()) editor.operations.deleteBlock(block.id)
  }

  function editorCommand(element: HTMLElement, command: TextCommand) {
    if (command === 'undo' || command === 'redo') return editor[command]()
    if (command !== 'paste') return exec(element, command)
    const paste = editor.capturePaste()
    if (paste) void readClipboard().then(text => {
      if (current()) paste(text)
    }).catch(() => {
      if (current()) showToast(t('menuPasteFailed'))
    })
  }

  function fieldCommand(element: HTMLElement, command: TextCommand) {
    if (command !== 'copy' && command !== 'selectAll' && !fieldWritable(element)) return
    if (command === 'paste') void pasteIntoField(element)
    else exec(element, command)
  }

  function openLink(href: string, preview: HTMLElement | null) {
    void openHref(classifyHref(href), href, editor.getSession().source?.path ?? null, preview)
      .catch(() => showToast(t('menuOpenLinkFailed')))
  }

  return {
    copy, cutBlock, editorCommand, fieldCommand, openLink,
    selectAllText: () => selectAllText(contentEl),
    copyHtml: (el: Element) => copy(htmlForClipboard(el)),
    copyAll: () => copy(editor.allRawText()),
    find: () => editor.openFind(),
    toggleTask: editor.operations.toggleTaskItem,
    editTable: (block: BlockView, cell?: TablePosition) => editor.operations.openTableForBlock(block, cell, current),
    deleteBlock: editor.operations.deleteBlock,
    insertBefore: editor.operations.insertParagraphBefore,
    insertAfter: editor.operations.insertParagraphAfter,
    insertMermaid: editor.operations.insertMermaidAfter,
    insertImageAfter: (id: string) => host.insertImageAfter(id, current),
    insertImageAtCaret: () => host.insertImageAtCaret(current),
    openDefaultApp: files.openDefaultApp,
    reveal: files.revealCurrent,
    close: files.closeFile,
    exportPdf: host.exportPdf,
    setSoftBreaks: (keep: boolean) => setSettings({ ...getSettings(), preserveSoftBreaksReading: keep }),
  }
}

export type MenuCommands = ReturnType<typeof createMenuCommands>
