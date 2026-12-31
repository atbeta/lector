import type { EditorView } from '@codemirror/view'
import { t } from './i18n.ts'
import { expandFence, wrapEdits, type WrapOptions } from './wrap.ts'

const FORMATS = {
  bold: { left: '**' },
  italic: { left: '*' },
  code: { left: '`' },
  get link() { return { left: '[', placeholder: 'url', emptyLabel: t('fmtLinkText') } },
} satisfies Record<string, WrapOptions>

export type InlineFormat = keyof typeof FORMATS

/** 快捷键和选区浮条共用同一个事务。格式化大文件时也只改标记，不替换整篇。 */
export function formatSelection(view: EditorView, kind: InlineFormat): void {
  const { doc, selection: { main } } = view.state
  const edit = wrapEdits(doc, main.from, main.to, FORMATS[kind])
  view.dispatch({
    changes: edit.changes,
    selection: { anchor: edit.selection.from, head: edit.selection.to },
    scrollIntoView: true,
    userEvent: edit.changes.length ? 'input' : 'select',
  })
}

/** 仅块档使用。普通回车不扫描前文，独立围栏才需要判断当前行是否为闭合符。 */
export function expandCodeFence(view: EditorView): boolean {
  const { doc, selection: { main } } = view.state
  if (!main.empty) return false
  const line = doc.lineAt(main.head)
  if (line.to !== main.head || !line.text.includes('```')) return false
  let fences = 0
  for (let n = 1; n < line.number; n++) {
    if (/^\s*```/.test(doc.line(n).text)) fences++
  }
  const expansion = expandFence(line.text, line.length, fences)
  if (!expansion) return false
  view.dispatch({
    changes: { from: main.head, insert: expansion.text.slice(line.length) },
    selection: { anchor: line.from + expansion.cursor },
    scrollIntoView: true,
    userEvent: 'input',
  })
  return true
}
