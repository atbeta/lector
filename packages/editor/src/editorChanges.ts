import type { DocumentSession } from './documentSession.ts'
import { outlineNeedsRefresh } from './outlineModel.ts'

/** 外围视图就绪后再订阅。编辑器的创建和正文操作都不依赖这些视图。 */
export interface EditorViewObserver {
  onModeChange(): void
  refreshOutline(): void
  onDirty(): void
  resetOutline(): void
  renderOutline(): void
  restoreReadingPosition(): void
  scheduleRecordPosition(): void
  /** 分片解析只刷新状态行，不触发草稿或大纲更新。 */
  onStatus(): void
}

interface ChangeDeps {
  session: Pick<DocumentSession, 'sessionId' | 'revision' | 'dirty'>
  isDirty(): boolean
  setDirtyIndicator(dirty: boolean): void
}

/** 每个编辑器独立发布变更。只有正文编辑推进修订号，写盘成功也要通知草稿监听器。 */
export function createEditorChanges({ session, isDirty, setDirtyIndicator }: ChangeDeps) {
  const observers = new Set<EditorViewObserver>()
  const listeners = new Set<() => void>()
  let contentChange = 0

  function subscribeView(observer: EditorViewObserver): () => void {
    observers.add(observer)
    return () => observers.delete(observer)
  }

  function onContentChange(listener: () => void): () => void {
    listeners.add(listener)
    return () => listeners.delete(listener)
  }

  function notifyView(event: keyof EditorViewObserver): void {
    const { sessionId } = session
    const change = contentChange
    for (const observer of [...observers]) {
      if (sessionId !== session.sessionId) return
      // 订阅者再次编辑时，新一轮脏状态已通知后面的视图。
      if (event === 'onDirty' && change !== contentChange) return
      if (observers.has(observer)) observer[event]()
    }
  }

  function publish(reason: 'edit' | 'save' | 'refresh', typingKind?: string): void {
    const { sessionId } = session
    const change = reason === 'refresh' ? contentChange : ++contentChange
    // 回调可以同步重开同一路径、继续编辑或提交保存。旧通知不能再落到新正文上。
    const current = () => sessionId === session.sessionId && change === contentChange
    session.dirty = isDirty()
    setDirtyIndicator(session.dirty)
    if (outlineNeedsRefresh(typingKind, typingKind === undefined)) notifyView('refreshOutline')
    if (reason !== 'refresh') {
      for (const listener of [...listeners]) {
        if (!current()) return
        if (listeners.has(listener)) listener()
      }
    }
    if (current()) notifyView('onDirty')
  }

  function markDirty(typingKind?: string): void {
    session.revision++
    publish('edit', typingKind)
  }

  function refreshDirty(reason: 'save' | 'refresh' = 'refresh'): void {
    publish(reason)
  }

  return { subscribeView, onContentChange, notifyView, markDirty, refreshDirty }
}
