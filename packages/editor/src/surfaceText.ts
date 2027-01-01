import type { Text } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'

// 块内与整篇 CM 共用输入路径，统一走事务，以便正文监听器与撤销链同时生效。
export function insertIntoView(view: EditorView, text: string, scrollIntoView: boolean): void {
  if (!text) return
  const pos = view.state.selection.main.head
  const insert = view.state.toText(text)
  view.dispatch({
    changes: { from: pos, insert },
    selection: { anchor: pos + insert.length },
    scrollIntoView,
  })
}

export function captureViewPaste(getView: () => EditorView | null): ((text: string) => void) | null {
  const view = getView()
  if (!view) return null
  const { doc, selection } = view.state
  return text => {
    if (!text || getView() !== view || view.state.doc !== doc || !view.state.selection.eq(selection)) return
    const { from, to } = selection.main
    // 剪贴板可能带 CRLF，光标偏移按 CM 实际插入的长度计算。
    const insert = view.state.toText(text)
    view.dispatch({
      changes: { from, to, insert },
      selection: { anchor: from + insert.length },
      userEvent: 'input.paste',
    })
  }
}

/** 修改未聚焦的切片。替换串里的 $& 和 $$ 是路径原文，不能交给字符串模板展开。 */
export function replaceInSlice(raw: string, token: string, replacement: string): string {
  if (!token || token === replacement) return raw
  return raw.replace(token, () => replacement)
}

/** 图片写回只需要第一个字面量命中。分段查找，重叠部分覆盖跨段的匹配，不复制整篇大文件。 */
function firstOffset(doc: Text, token: string): number {
  const step = Math.max(16 * 1024, token.length)
  for (let start = 0; start <= doc.length - token.length; start += step) {
    const end = Math.min(doc.length, start + step + token.length - 1)
    const offset = doc.sliceString(start, end).indexOf(token)
    if (offset >= 0) return start + offset
  }
  return -1
}

export function replaceInView(view: EditorView, find: string, replacement: string): boolean {
  if (!find) return false
  // CM 按 LF 寻址。多行输入与当前正文比较时也使用同一口径。
  const token = find.replace(/\r\n?/g, '\n')
  const at = firstOffset(view.state.doc, token)
  if (at < 0) return false
  const insert = replacement.replace(/\r\n?/g, '\n')
  if (token !== insert) view.dispatch({ changes: { from: at, to: at + token.length, insert } })
  return true
}
