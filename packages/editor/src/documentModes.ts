import { createBlockTableLifecycle, type BlockTableHost } from './blockTable.ts'
import { createViewMode } from './viewMode.ts'
import type { EditorHistory } from './editorHistory.ts'
import type { createFocusedBlock } from './focusedBlock.ts'
import type { createSourceEditor } from './sourceDocument.ts'

interface ModeHost extends BlockTableHost {
  sourceEditor: Pick<ReturnType<typeof createSourceEditor>, 'isActive' | 'mount' | 'destroy' | 'mountedText'>
  history: Pick<EditorHistory, 'captureMode' | 'retainBlocks' | 'reset'>
  focus: Pick<ReturnType<typeof createFocusedBlock>, 'release' | 'finalizeFocused' | 'defocus'>
  isLarge(): boolean
  closeFindBar(): void
  refreshDirty(): void
  notifyView(event: 'onModeChange' | 'renderOutline'): void
}

/** 档位选择跟随编辑器，正文、挂载的视图与历史只属于当前会话。 */
export function createDocumentModes(host: ModeHost) {
  const { session, sourceEditor, history, focus, isLarge, closeFindBar, refreshDirty, notifyView } = host
  const blocks = createBlockTableLifecycle(host)
  const mode = createViewMode({
    isLarge, sourceMounted: sourceEditor.isActive, defocus: focus.defocus, render,
    onChange: () => notifyView('onModeChange'),
  })
  let generation = 0

  async function enterSource(current: () => boolean): Promise<void> {
    closeFindBar()
    if (!current()) return
    focus.finalizeFocused()
    if (!current() || !session.source) return

    const snapshot = history.captureMode()
    const { focusedId } = session
    focus.release(true)
    blocks.detach()
    try {
      sourceEditor.mount(snapshot.text, session.source.text)
    } catch (error) {
      // 挂载失败时块表仍有效。重画接回原聚焦块、选区和输入历史，并恢复尾部解析。
      if (current()) {
        session.focusedId = focusedId
        await mode.restoreBlockMode()
      }
      throw error
    }
    if (!current()) return
    snapshot.commit()
    notifyView('renderOutline')
  }

  function leaveSource(current: () => boolean): void {
    closeFindBar()
    if (!current()) return
    // 挂载时的正文决定能否沿用原表，保存回执只更新磁盘基线。
    const snapshot = history.captureMode()
    const changed = snapshot.text !== sourceEditor.mountedText()
    sourceEditor.destroy(true)
    if (!current()) return
    if (changed) history.retainBlocks(blocks.replace(snapshot.text))
    snapshot.commit()
    refreshDirty()
    if (current() && !changed) notifyView('renderOutline')
  }

  async function render(): Promise<void> {
    if (!session.source || isLarge()) return
    const source = mode.getViewMode() === 'source'
    if (source && sourceEditor.isActive()) return
    const ticket = ++generation
    const current = () => ticket === generation
    if (source) return enterSource(current)
    if (sourceEditor.isActive()) leaveSource(current)
    if (current()) await blocks.render()
  }

  /** 空白文档先选编辑档，首屏绘制直接挂载目标块。后续操作可随时接管焦点。 */
  function renderInitial(emptyFocus: string | null): void {
    const ticket = generation
    if (emptyFocus !== null) {
      session.focusedId = emptyFocus
      void mode.setViewMode('edit')
    }
    // 从源码档切出已触发绘制，切档通知也可能重开文档。
    if (ticket === generation) void render()
  }

  function restoreBlocks(raw: string): void {
    generation++
    focus.release(false)
    blocks.detach()
    history.retainBlocks(blocks.replace(raw))
  }

  /** 换文档直接释放，不把旧源码提交到新块表。 */
  function reset(): void {
    const { sessionId } = session
    generation++
    mode.cancelTransition()
    // 移除输入框或编辑器可能触发失焦，回调若已换文档，后续清理会误伤新会话。
    closeFindBar()
    if (sessionId !== session.sessionId) return
    focus.release(false)
    if (sessionId !== session.sessionId) return
    history.reset()
    blocks.reset()
    if (sessionId === session.sessionId) sourceEditor.destroy(false)
  }

  return { getViewMode: mode.getViewMode, setViewMode: mode.setViewMode, render, renderInitial, restoreBlocks, reset }
}
