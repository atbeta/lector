import { createSourceDocument, type SourceDocument } from '@lector/core'
import { setCurrentMdPath } from './asset.ts'
import { openBlockTable } from './blockTable.ts'
import { resetSession, type DocumentSession } from './documentSession.ts'
import type { createDocumentModes } from './documentModes.ts'
import type { createLargeDocument } from './largeDocument.ts'
import type { createProgressiveParse } from './progressiveParse.ts'

interface LifecycleHost {
  session: DocumentSession
  contentEl: HTMLElement
  modes: Pick<ReturnType<typeof createDocumentModes>, 'reset' | 'getViewMode' | 'setViewMode' | 'render'>
  large: Pick<ReturnType<typeof createLargeDocument>,
    'configure' | 'overBlockBudget' | 'mountLargeDocument' | 'beginWordCount' | 'destroy'>
  parsing: Pick<ReturnType<typeof createProgressiveParse>, 'beginOpen' | 'start'>
  beginMode(text: string): void
  focusBlock(id: string): void
  refreshDirty(): void
  notifyView(event: 'resetOutline' | 'renderOutline' | 'restoreReadingPosition'): void
}

/** 打开、重载和关闭走同一个清理入口。保留会话对象，让已装配的操作始终读到当前文档。 */
export function createDocumentLifecycle({
  session, contentEl, modes, large, parsing, beginMode, focusBlock, refreshDirty, notifyView,
}: LifecycleHost) {
  function reset(source: SourceDocument | null): boolean {
    modes.reset()
    large.destroy()
    resetSession(session, source)
    setCurrentMdPath(source?.path ?? null)
    // 同一路径重开也会复用块 id，先撤掉旧目录及其待执行的刷新。
    const { sessionId } = session
    notifyView('resetOutline')
    return sessionId === session.sessionId
  }

  function resetDocument(): void {
    if (reset(null)) refreshDirty()
  }

  function loadSession(path: string, raw: string, mtimeMs = Date.now(), byteLen?: number): void {
    const source = createSourceDocument(path, raw, mtimeMs)
    if (!reset(source)) return
    const { sessionId } = session
    const current = () => sessionId === session.sessionId
    const { text } = source
    // 先按字节和最长连续行预检，再按首屏密度估算全文块数。超预算时丢弃首屏解析器。
    const opened = large.configure(text, byteLen ?? new Blob([raw]).size) ? null : parsing.beginOpen(text)
    contentEl.replaceChildren()
    contentEl.scrollTop = 0
    if (!opened || large.overBlockBudget(opened.blocks.length, opened.covered, text.length)) {
      void modes.setViewMode('source')
      if (!current()) return
      large.mountLargeDocument()
    } else {
      const emptyFocus = openBlockTable(session, opened.blocks)
      beginMode(text)
      // 首屏绘制和视图通知都可能重入加载。先把任务交给本会话，重开时 reset 才能取消它。
      if (opened.parser) {
        large.beginWordCount()
        parsing.start(opened.parser)
      }
      void modes.render()
      if (!current()) return
      if (emptyFocus) {
        void modes.setViewMode('edit')
        requestAnimationFrame(() => {
          if (current() && modes.getViewMode() === 'edit') focusBlock(emptyFocus)
        })
      }
    }

    if (!current()) return
    refreshDirty()
    if (!current()) return
    notifyView('restoreReadingPosition')
    if (current()) notifyView('renderOutline')
  }

  return { loadSession, resetDocument }
}
