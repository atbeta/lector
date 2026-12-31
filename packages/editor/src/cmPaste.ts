import type { EditorView } from '@codemirror/view'
import { linkifyPastedUrl } from './wrap.ts'
import { htmlToMarkdown } from '@lector/core'

/** 比较时忽略空白：只看「转出来的是不是还是那堆字」。 */
function sameIgnoringSpace(a: string, b: string): boolean {
  return a.replace(/\s+/g, ' ').trim() === b.replace(/\s+/g, ' ').trim()
}

/** 保留原生粘贴的空白和换行。选词加链优先于浏览器附带的 HTML。 */
export function markdownFromClipboard(data: Pick<DataTransfer, 'getData'> | null, selected = ''): string | null {
  if (!data) return null
  const plain = data.getData('text/plain')
  if (selected && plain) {
    const link = linkifyPastedUrl(selected, plain)
    if (link) return link
  }
  const html = data.getData('text/html')
  if (!html) return null
  const markdown = htmlToMarkdown(html)
  if (!markdown) return null
  return plain && sameIgnoringSpace(markdown, plain) ? null : markdown
}

export function pasteAsMarkdown(event: ClipboardEvent, view: EditorView): boolean {
  const { selection, doc } = view.state
  const { from, to } = selection.main
  const selected = selection.ranges.length === 1 && from !== to && doc.lineAt(from).to >= to
    ? doc.sliceString(from, to) : ''
  const markdown = markdownFromClipboard(event.clipboardData, selected)
  if (markdown === null) return false
  // 由 CM 计算换行规整后的光标偏移，整次粘贴只占一笔历史。
  view.dispatch(view.state.replaceSelection(markdown), { scrollIntoView: true, userEvent: 'input.paste' })
  event.preventDefault()
  return true
}
