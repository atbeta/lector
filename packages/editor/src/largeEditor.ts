import type { ChangeDesc } from '@codemirror/state'
import { formatCount } from '@lector/core'
import { mountEditor, type CmHandle } from './cm.ts'
import { bindDocumentScroll } from './documentSurface.ts'
import { h } from './domElement.ts'
import { t } from './i18n.ts'
import { closeSelectionBubble, openSelectionBubble } from './selectionBubble.ts'
import { getSettings } from './settings.ts'

interface LargeEditorOptions {
  contentEl: HTMLElement
  text: string
  bytes: number
  totalLines: number
  onDocChanged(changes: ChangeDesc): void
  onScroll(): void
}

function notice(bytes: number, totalLines: number) {
  const bar = h('div', 'recover-bar large-file-bar')
  bar.setAttribute('role', 'status')
  const message = h('span', 'recover-text')
  message.textContent = t('largeFileNotice', {
    size: (bytes / 1048576).toFixed(1),
    lines: formatCount(totalLines),
  })
  bar.append(message)
  return bar
}

/** 整篇 CM 自己滚动。只清理这次挂载持有的节点与监听，不能按选择器误删后来者。 */
export function mountLargeEditor({
  contentEl, text, bytes, totalLines, onDocChanged, onScroll,
}: LargeEditorOptions): CmHandle {
  const host = h('div', 'large-doc-host')
  const bar = notice(bytes, totalLines)
  const root = document.documentElement
  const { autoCharacterPairs, showWhitespace } = getSettings()
  let cm: CmHandle | undefined
  let unbind: (() => void) | undefined
  let disposed = false

  function destroy() {
    if (disposed) return
    disposed = true
    unbind?.()
    if (cm) closeSelectionBubble()
    try {
      cm?.destroy()
    } finally {
      host.remove()
      bar.remove()
      contentEl.classList.remove('large-doc')
      root.classList.remove('large-file')
    }
  }

  try {
    contentEl.classList.add('large-doc')
    root.classList.add('large-file')
    contentEl.appendChild(host)
    cm = mountEditor(host, text, () => {}, {
      autoCharacterPairs,
      showWhitespace,
      pasteHtmlAsMarkdown: true,
      // 整篇能力和大文件性能限制是两个独立开关。变更只传范围，避免逐键复制全文。
      wholeDocument: true,
      largeDocument: true,
      onDocChanged,
      onSelectionChange(selection) {
        if (!cm) return
        if (selection) openSelectionBubble(selection, cm.view)
        else closeSelectionBubble()
      },
    })
    unbind = bindDocumentScroll(cm.view, onScroll)
    document.body.appendChild(bar)
    return { ...cm, destroy }
  } catch (error) {
    destroy()
    throw error
  }
}
