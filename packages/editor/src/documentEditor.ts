import type { EditorView } from '@codemirror/view'
import { createEditorHistory } from './editorHistory.ts'
import { createFocusedBlock } from './focusedBlock.ts'
import { setCurrentMdPath } from './asset.ts'
import { findBar, closeFindBar, refreshFindBar, paintFindBlock } from './findBar.ts'
import { showToast } from './feedback.ts'
import { createEditorChanges, type EditorViewObserver } from './editorChanges.ts'
import { createBlockRenderer } from './blockRenderer.ts'
import { createProgressiveParse } from './progressiveParse.ts'
import type { PreviewSettings } from './blockPaint.ts'
import { previewSettings } from './previewSettings.ts'
import { createBlockSurface } from './blockSurface.ts'
import { createBlockText } from './blockText.ts'
import { createFileDocument, type FileDocument } from './documentFile.ts'
import { createActiveSurface } from './activeSurface.ts'
import { createDocumentModes } from './documentModes.ts'
import { createDocumentLifecycle } from './documentLifecycle.ts'
import { t } from './i18n.ts'
import { createDocumentSession, type DocumentSession } from './documentSession.ts'
import type { CaretIntent } from './caretNavigation.ts'
import { createBlockOperations, type BlockOperations } from './blockOperations.ts'
import { createLargeDocument } from './largeDocument.ts'
import { createSourceEditor } from './sourceDocument.ts'
import type { ViewMode } from './viewMode.ts'

export type { EditorViewObserver } from './editorChanges.ts'

export interface DocumentEditor {
  getViewMode(): ViewMode
  setViewMode(mode: ViewMode): Promise<void>
  subscribeView(observer: EditorViewObserver): () => void
  getSession(): Readonly<DocumentSession>
  getCmView(): EditorView | null
  isLarge(): boolean
  getLargeInfo(): { bytes: number; totalLines: number; words: number | null }
  activeScroller(): HTMLElement | null
  getBlockElement(id: string): HTMLElement | undefined
  readonly file: FileDocument
  render(): Promise<void>
  updatePreviewSettings(settings: PreviewSettings): void
  focusBlock(id: string, intent?: CaretIntent): void
  defocus(): void
  finalizeFocused(): void
  allRawText(): string
  capturePaste(): ((text: string) => void) | null
  insertImageMarkdownAtCaret(md: string): void
  replaceInDocument(find: string, replacement: string): boolean
  openFind(): void
  /** 全局 ⌘Z：整篇 CM 有历史先走它，否则落到块级操作 / 切档快照。 */
  undo(): boolean
  /** 全局重做：兜底重做（块级操作 / 切档快照）在先，承载自己的重做历史殿后。 */
  redo(): boolean
  operations: BlockOperations
  /** 当前是否在源码档（整篇一个 CM）。大纲据此说明「这里不提供大纲」。 */
  isSourceMode(): boolean
  sourcePlainText(): string | null
}

export function createDocumentEditor({ contentEl }: { contentEl: HTMLElement }): DocumentEditor {
  const session = createDocumentSession()
  const { subscribeView, notifyView, onContentChange, markDirty, refreshDirty } = createEditorChanges({
    session,
    isDirty: () => surface().isDirty(),
    setDirtyIndicator: dirty => document.documentElement.classList.toggle('dirty', dirty),
  })

  const blockText = createBlockText(session)
  const large = createLargeDocument({
    contentEl,
    getSourceText: () => session.source?.text ?? '',
    onDirty: markDirty,
    onScroll: () => notifyView('scheduleRecordPosition'),
    onWordsReady: () => notifyView('onStatus'),
  })

  const sourceEditor = createSourceEditor({
    contentEl,
    onDocChanged: markDirty,
    onScroll: () => notifyView('scheduleRecordPosition'),
    onUndoFallback: () => history.undoFallback(),
    onRedoFallback: () => history.redoFallback(),
  })

  const renderer = createBlockRenderer({
    session, contentEl, getViewMode: () => modes.getViewMode(), blocksMounted,
    mountFocused: (el, host, block) => focus.mountFocused(el, host, block),
    settings: previewSettings(),
    onBlockPaint: block => paintFindBlock(contentEl, block),
    onShellsDone: () => notifyView('renderOutline'),
  })

  const parsing = createProgressiveParse({
    session,
    yieldDelay: renderer.yieldDelay,
    onDrop: renderer.forget,
    onBatch: renderer.appendParsed,
    onStatus: () => notifyView('onStatus'),
    onOutline: () => notifyView('renderOutline'),
    onComplete(paint, changed) {
      const { sessionId } = session
      if (paint && changed) void render()
      else if (paint) notifyView('renderOutline')
      // 大纲和脏状态订阅者都可能同步重开文档。
      if (session.sessionId !== sessionId) return
      refreshDirty()
      if (session.sessionId === sessionId) refreshFindBar(contentEl)
    },
  })

  const operations = createBlockOperations({
    session, text: blockText, blocksMounted,
    invalidateBlock: id => focus.invalidate(id),
    markDirty,
    render: () => render(),
    focusBlock: (id, intent) => focus.focusBlock(id, intent),
    forgetBlockViews: removed => focus.forgetBlockViews(removed),
    focusAfterStructuralEdit: (id, intent) => focus.focusAfterStructuralEdit(id, intent),
    insertImageMarkdownAtCaret,
    onUndo: (label) => showToast(label),
    // 在改变块表结构之前结算尾部占位，避免后续解析覆盖新插入的块。
    beforeStructuralEdit: parsing.flush,
    // 切档撤销的落点：把整篇换成给定正文。当前在哪一档就走哪一档的承载。
    replaceWholeDocument: raw => surface().restoreWhole(raw),
    // 重做基线的正文口径：与「保存会写什么」同源（见 documentSurface 的注释）。
    wholeText: () => surface().saveText(),
  })

  const history = createEditorHistory({
    surface: () => surface(), operations,
    findBlock: renderer.findBlock,
    reveal(id) {
      void render()
      renderer.getElement(id)?.scrollIntoView({ behavior: 'auto', block: 'center' })
    },
    onEmpty: direction => showToast(t(direction === 'undo' ? 'undoNothing' : 'redoNothing')),
  })

  const focus = createFocusedBlock({
    session, renderer, operations, history, blocksMounted,
    render,
    syncBlockText(block, raw) {
      blockText.syncInput(block, raw)
      // 当前输入已经在 CM 内显示，预览设置变化时无需重挂。
      renderer.remember(block)
      markDirty(block.kind)
    },
    finalizeBlock(block, refresh) {
      blockText.finalize(block)
      if (refresh) refreshDirty()
    },
  })

  const modes = createDocumentModes({
    session, sourceEditor, renderer, parsing, history, focus,
    isLarge: large.isActive, closeFindBar: () => closeFindBar(contentEl), refreshDirty, notifyView,
  })
  const lifecycle = createDocumentLifecycle({
    session, contentEl, modes, large, parsing, refreshDirty, notifyView,
    beginMode: history.beginMode, focusBlock: focus.focusBlock,
  })

  const blockSurface = createBlockSurface({
    session, contentEl, text: blockText, focus, operations, markDirty, render,
    blocksMounted, flushParsing: parsing.flush,
    restoreBlocks: modes.restoreBlocks,
    scrollTo: id => renderer.getElement(id)?.scrollIntoView({ behavior: 'auto', block: 'center' }),
  })

  const surface = createActiveSurface({ session, blocks: blockSurface, sourceEditor, large })

  /** 块 DOM 现在挂在 #content 里。源码档 / 大文件档都是整篇一个 CM，块不画。 */
  function blocksMounted(): boolean {
    return surface().kind === 'blocks'
  }

  function updatePreviewSettings(settings: PreviewSettings): void {
    const diagramsChanged = renderer.configure(settings)
    // 源码档只更新缓存判据。回到块档才画，整篇 CM 和撤销历史不受影响。
    if (!session.source || !blocksMounted()) return
    if (diagramsChanged) focus.refreshDiagram()
    void render()
    notifyView('renderOutline')
  }

  function render(): Promise<void> {
    return modes.render()
  }

  function insertImageMarkdownAtCaret(md: string) {
    surface().insertAtCaret(md)
  }

  function openFind() {
    // 整篇 CM（源码档 / 大文件档）走它的源码查找：装饰 + 上一个/下一个，不做替换。
    const target = surface().findTarget()
    if (!target) {
      // 整篇 CM 还没挂上：查找等挂载之后再说。
      showToast(t('findLargeUnavailable'))
      return
    }
    findBar(target, contentEl, onContentChange)
  }

  function onSaved(pathChanged: boolean): void {
    if (pathChanged) {
      setCurrentMdPath(session.source?.path ?? null)
      // 相对图片以新路径为准，正在输入的 CM 不重挂。
      renderer.invalidatePreviews()
    }
    if (blocksMounted()) {
      focus.preserveOnSave()
      void render()
    }
    refreshDirty('save')
  }

  return {
    getSession: () => session,
    getViewMode: modes.getViewMode,
    setViewMode: modes.setViewMode,
    subscribeView,
    getCmView: () => surface().wholeView() ?? focus.getView(),
    isLarge: large.isActive,
    getLargeInfo: large.getInfo,
    activeScroller: () => surface().scroller(),
    getBlockElement: renderer.getElement,
    file: createFileDocument({
      session, ...lifecycle, surface, onSaved, onContentChange,
      finalizeFocused: focus.finalizeFocused,
      onStatus: () => notifyView('onStatus'),
    }),
    render,
    updatePreviewSettings,
    focusBlock: focus.focusBlock,
    defocus: focus.defocus,
    finalizeFocused: focus.finalizeFocused,
    allRawText: () => surface().text(),
    capturePaste: () => surface().capturePaste(),
    insertImageMarkdownAtCaret,
    replaceInDocument: (find, replacement) => surface().replaceText(find, replacement),
    openFind,
    undo: history.undo,
    redo: history.redo,
    operations,
    isSourceMode: () => surface().kind === 'source',
    sourcePlainText() {
      const active = surface()
      return active.kind === 'source' ? active.text() : null
    },
  }
}
