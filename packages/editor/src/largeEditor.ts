import type { ChangeDesc } from '@codemirror/state'
import { formatCount } from '@lector/core'
import type { CmHandle } from './cm.ts'
import { mountWholeEditor } from './wholeEditor.ts'
import { h } from './domElement.ts'
import { t } from './i18n.ts'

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

/** 大文件档只额外管理降级提示和窗口样式。 */
export function mountLargeEditor({
  contentEl, text, bytes, totalLines, onDocChanged, onScroll,
}: LargeEditorOptions): CmHandle {
  const bar = notice(bytes, totalLines)
  const root = document.documentElement
  let editor: CmHandle | undefined
  let disposed = false

  function destroy() {
    if (disposed) return
    disposed = true
    bar.remove()
    root.classList.remove('large-file')
    editor?.destroy()
  }

  try {
    root.classList.add('large-file')
    editor = mountWholeEditor({ kind: 'large', contentEl, text, onDocChanged, onScroll })
    document.body.appendChild(bar)
    return { ...editor, destroy }
  } catch (error) {
    destroy()
    throw error
  }
}
