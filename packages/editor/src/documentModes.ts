import { rebuildBlockTable } from './blockTable.ts'
import { createViewMode } from './viewMode.ts'
import type { DocumentSession } from './documentSession.ts'
import type { EditorHistory } from './editorHistory.ts'
import type { createBlockRenderer } from './blockRenderer.ts'
import type { createFocusedBlock } from './focusedBlock.ts'
import type { createProgressiveParse } from './progressiveParse.ts'
import type { createSourceEditor } from './sourceDocument.ts'

interface ModeHost {
  session: DocumentSession
  sourceEditor: Pick<ReturnType<typeof createSourceEditor>, 'isActive' | 'mount' | 'destroy' | 'mountedText'>
  renderer: Pick<ReturnType<typeof createBlockRenderer>, 'render' | 'detach' | 'forget' | 'reset'>
  parsing: Pick<ReturnType<typeof createProgressiveParse>, 'reset' | 'pause' | 'resume'>
  history: Pick<EditorHistory, 'settleMode' | 'retain' | 'discardBlockOps' | 'reset'>
  focus: Pick<ReturnType<typeof createFocusedBlock>, 'release' | 'finalizeFocused' | 'defocus'>
  isLarge(): boolean
  closeFindBar(): void
  refreshDirty(): void
  notifyView(event: 'onModeChange' | 'renderOutline'): void
}

/** 档位选择跟随编辑器，正文、挂载的视图与历史只属于当前会话。 */
export function createDocumentModes({
  session, sourceEditor, renderer, parsing, history, focus, isLarge, closeFindBar, refreshDirty, notifyView,
}: ModeHost) {
  const { getViewMode, setViewMode } = createViewMode({
    isLarge, defocus: focus.defocus, render, onChange: () => notifyView('onModeChange'),
  })

  function enterSource(): void {
    if (sourceEditor.isActive()) return
    const { sessionId } = session
    closeFindBar()
    focus.finalizeFocused()
    // 结算会同步刷新视图。若期间重开或切档，新的渲染已接管正文。
    if (sessionId !== session.sessionId || !session.source || getViewMode() !== 'source' || sourceEditor.isActive()) {
      return
    }
    const text = history.settleMode()
    history.discardBlockOps()
    focus.release(true)
    parsing.pause()
    renderer.detach()
    // 显示当前正文，判脏仍以磁盘原文为准。
    sourceEditor.mount(text, session.source.text)
    notifyView('renderOutline')
  }

  /** 旧解析和结构撤销都持有块对象。只有原文与类型不变的块可沿用预览和输入历史。 */
  function replaceBlockTable(text: string): void {
    parsing.reset()
    const previous = session.blocks
    const kept = rebuildBlockTable(session, text)
    for (const block of previous) {
      if (!kept.has(block.id)) renderer.forget(block.id)
    }
    history.retain(kept)
    history.discardBlockOps()
  }

  function leaveSource(): void {
    closeFindBar()
    // 在 CM 卸载前取含原始行尾的快照。保存回执也可能改变行尾映射。
    const text = history.settleMode()
    const changed = text !== sourceEditor.mountedText()
    sourceEditor.destroy(true)
    if (changed) replaceBlockTable(text)
    refreshDirty()
    // 标题签名未变时也要清掉源码档的大纲提示。
    if (!changed) notifyView('renderOutline')
  }

  async function render(): Promise<void> {
    // 空态归文件外框管理，大文件的整篇 CM 由加载流程挂载。
    if (!session.source || isLarge()) return
    if (getViewMode() === 'source') return enterSource()
    if (sourceEditor.isActive()) {
      const { sessionId } = session
      leaveSource()
      if (sessionId !== session.sessionId || sourceEditor.isActive()) return
    }
    // 只有最后一轮屏外占位挂载完成，才允许解析器继续追加块。
    parsing.pause()
    await renderer.render(parsing.resume)
  }

  function restoreBlocks(raw: string): void {
    focus.release(false)
    renderer.detach()
    replaceBlockTable(raw)
  }

  /** 换文档时直接释放，不能将旧源码提交到新块表，也不能接回旧历史。 */
  function reset(): void {
    closeFindBar()
    focus.release(false)
    history.reset()
    parsing.reset()
    renderer.reset()
    sourceEditor.destroy(false)
  }

  return { getViewMode, setViewMode, render, restoreBlocks, reset }
}
