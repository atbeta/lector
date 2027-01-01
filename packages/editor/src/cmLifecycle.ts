import type { EditorView, ViewUpdate } from '@codemirror/view'
import type { CmSelection, EditorialConfig } from './cmConfig.ts'

/** 多行选区取两端的并集。浮条只读坐标时不用为大文件的全选复制全文。 */
function readSelection(view: EditorView): CmSelection | null {
  const { doc, selection: { main: sel } } = view.state
  if (!view.hasFocus || sel.empty) return null
  const from = view.coordsAtPos(sel.from)
  const to = view.coordsAtPos(sel.to)
  if (!from || !to) return null
  const left = Math.min(from.left, to.left)
  const right = Math.max(from.right, to.right)
  const top = Math.min(from.top, to.top)
  const bottom = Math.max(from.bottom, to.bottom)
  return {
    get text() { return doc.sliceString(sel.from, sel.to) },
    from: sel.from,
    to: sel.to,
    rect: new DOMRect(left, top, Math.max(1, right - left), Math.max(1, bottom - top)),
  }
}

/** 旧挂载的更新监听和延迟撤销不能跨过切档、切块或换文件。 */
export function createCmLifecycle(config: EditorialConfig, onChange: (text: string) => void) {
  let disposed = false
  const pending = new Set<number>()

  // 兜底操作可能重建块表、销毁当前视图，必须等本次键盘事件结束。
  function deferHistory(action: (() => boolean) | undefined) {
    if (disposed || !action) return
    const timer = window.setTimeout(() => {
      pending.delete(timer)
      if (!disposed) action()
    }, 0)
    pending.add(timer)
  }

  function update(change: ViewUpdate) {
    if (disposed) return
    if (change.docChanged) {
      // 整篇编辑器直接使用变更范围和事务。大文件即使漏传回调也不能逐键复制全文。
      if (config.onDocChanged) config.onDocChanged(change.changes.desc, change.transactions)
      else if (!config.largeDocument) onChange(change.state.doc.toString())
    }
    // 正文通知可能同步切走文档。旧选区不能覆盖新视图的浮条。
    if (!disposed && config.onSelectionChange && (change.selectionSet || change.docChanged || change.focusChanged)) {
      config.onSelectionChange(readSelection(change.view))
    }
  }

  return {
    get disposed() { return disposed },
    update,
    deferHistory,
    dispose() {
      disposed = true
      for (const timer of pending) window.clearTimeout(timer)
      pending.clear()
    },
  }
}
