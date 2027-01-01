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
  modes: Pick<ReturnType<typeof createDocumentModes>, 'reset' | 'setViewMode' | 'renderInitial'>
  large: Pick<ReturnType<typeof createLargeDocument>,
    'prepareOpen' | 'mountLargeDocument' | 'beginWordCount' | 'destroy'>
  parsing: Pick<ReturnType<typeof createProgressiveParse>, 'beginOpen' | 'start'>
  beginMode(text: string): void
  refreshDirty(): void
  notifyView(event: 'resetOutline' | 'renderOutline' | 'restoreReadingPosition'): void
}

/** 打开、重载和关闭走同一个清理入口。保留会话对象，让已装配的操作始终读到当前文档。 */
export function createDocumentLifecycle({
  session, contentEl, modes, large, parsing, beginMode, refreshDirty, notifyView,
}: LifecycleHost) {
  /** 释放旧承载后再更换会话。清理和视图通知都可能同步重开同一路径。 */
  function reset(source: SourceDocument | null) {
    const previous = session.sessionId
    modes.reset()
    if (previous !== session.sessionId) return
    large.destroy()
    if (previous !== session.sessionId) return
    resetSession(session, source)
    setCurrentMdPath(source?.path ?? null)
    const { sessionId } = session
    notifyView('resetOutline')
    return () => sessionId === session.sessionId
  }

  function resetDocument(): void {
    const current = reset(null)
    if (current?.()) refreshDirty()
  }

  function mountInitial(text: string, bytes: number, current: () => boolean): void {
    const head = large.prepareOpen(text, bytes, parsing.beginOpen)
    if (!current()) return
    contentEl.replaceChildren()
    if (!current()) return
    contentEl.scrollTop = 0
    if (!head) {
      void modes.setViewMode('source')
      if (current()) large.mountLargeDocument()
      return
    }

    const emptyFocus = openBlockTable(session, head.blocks)
    beginMode(text)
    // 绘制和通知可能重开文档。先登记尾部任务，重置时才能一起取消。
    if (head.parser) {
      large.beginWordCount()
      parsing.start(head.parser)
    }
    modes.renderInitial(emptyFocus)
  }

  function loadSession(path: string, raw: string, mtimeMs = Date.now(), byteLen?: number): void {
    const source = createSourceDocument(path, raw, mtimeMs)
    const current = reset(source)
    if (!current?.()) return
    mountInitial(source.text, byteLen ?? new Blob([raw]).size, current)
    if (!current()) return
    refreshDirty()
    if (!current()) return
    notifyView('restoreReadingPosition')
    if (current()) notifyView('renderOutline')
  }

  return { loadSession, resetDocument }
}
