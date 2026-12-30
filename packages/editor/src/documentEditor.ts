import type { EditorView } from '@codemirror/view'
import { createEditorHistory } from './editorHistory.ts'
import { createFocusedBlock } from './focusedBlock.ts'
import { setCurrentMdPath } from './asset.ts'
import { findBar, closeFindBar, refreshFindBar } from './findBar.ts'
import { showToast } from './feedback.ts'
import { outlineNeedsRefresh } from './outlineModel.ts'
import { createBlockRenderer } from './blockRenderer.ts'
import { createProgressiveParse } from './progressiveParse.ts'
import type { PreviewSettings } from './blockPaint.ts'
import { previewSettings } from './previewSettings.ts'
import { createBlockSurface } from './blockSurface.ts'
import { createBlockText } from './blockText.ts'
import { createFileDocument, type FileDocument } from './documentFile.ts'
import { rebaseBlocks } from './blockBaseline.ts'
import { createDocumentModes } from './documentModes.ts'
import { createDocumentLifecycle } from './documentLifecycle.ts'
import { t } from './i18n.ts'
import { createDocumentSession, sameVersion, type DocumentSession } from './documentSession.ts'
import type { CaretIntent } from './caretNavigation.ts'
import { createBlockOperations, type BlockOperations } from './blockOperations.ts'
import { createLargeDocument } from './largeDocument.ts'
import { createSourceEditor } from './sourceDocument.ts'
import { createWholeDocumentSurface, type DocumentSurface } from './documentSurface.ts'
import type { ViewMode } from './viewMode.ts'

/** 外围视图就绪后再订阅。编辑器的创建和正文操作都不依赖这些视图。 */
export interface EditorViewObserver {
  onModeChange(): void
  refreshOutline(): void
  onDirty(): void
  resetOutline(): void
  renderOutline(): void
  restoreReadingPosition(): void
  scheduleRecordPosition(): void
  /** 解析向前推进时刷新状态行。不走 onDirty，避免每片都重建大纲、记草稿。 */
  onStatus(): void
}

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
  const observers = new Set<EditorViewObserver>()
  function subscribeView(observer: EditorViewObserver): () => void {
    observers.add(observer)
    return () => observers.delete(observer)
  }
  function notifyView(event: keyof EditorViewObserver): void {
    for (const observer of observers) observer[event]()
  }

  const contentListeners = new Set<() => void>()
  function onContentChange(listener: () => void): () => void {
    contentListeners.add(listener)
    return () => contentListeners.delete(listener)
  }

  const blockText = createBlockText(session)
  const large = createLargeDocument({
    contentEl,
    getSourceText: () => session.source?.text ?? '',
    onDirty: () => markDirty(),
    onScroll: () => notifyView('scheduleRecordPosition'),
    onWordsReady: () => notifyView('onStatus'),
  })

  const sourceEditor = createSourceEditor({
    contentEl,
    onDocChanged: () => markDirty(),
    onScroll: () => notifyView('scheduleRecordPosition'),
    onUndoFallback: () => history.undoFallback(),
    onRedoFallback: () => history.redoFallback(),
  })

  const renderer = createBlockRenderer({
    session, contentEl, getViewMode: () => modes.getViewMode(), blocksMounted,
    mountFocused: (el, host, block) => focus.mountFocused(el, host, block),
    settings: previewSettings(),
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
      if (paint && changed) void render()
      else if (paint) notifyView('renderOutline')
      refreshDirty()
      refreshFindBar()
    },
  })

  const operations = createBlockOperations({
    session, text: blockText,
    markDirty: () => markDirty(),
    render: () => render(),
    focusBlock: (id, intent) => focus.focusBlock(id, intent),
    forgetBlockViews: removed => focus.forgetBlockViews(removed),
    focusAfterStructuralEdit: (id, intent) => focus.focusAfterStructuralEdit(id, intent),
    insertImageMarkdownAtCaret,
    onUndo: (label) => showToast(label),
    // 拆块 / 插图会往块表里塞 end 为 0 的新块。解析没完时先排空，避免把占位块的尾巴算成整篇。
    beforeStructuralEdit: parsing.flush,
    // 切档撤销的落点：把整篇换成给定正文。当前在哪一档就走哪一档的承载。
    replaceWholeDocument: raw => surface().restoreWhole(raw),
    // 重做基线的正文口径：与「保存会写什么」同源（见 documentSurface 的注释）。
    wholeText: () => surface().saveText(),
  })

  const history = createEditorHistory({
    surface, operations,
    findBlock: renderer.findBlock,
    reveal(id) {
      void render()
      renderer.getElement(id)?.scrollIntoView({ behavior: 'auto', block: 'center' })
    },
    onEmpty: direction => showToast(t(direction === 'undo' ? 'undoNothing' : 'redoNothing')),
  })

  const focus = createFocusedBlock({
    session, renderer, operations, history, blocksMounted,
    markDirty, render,
    syncBlockText(block, raw) {
      blockText.syncInput(block, raw)
      // 当前输入已经在 CM 内显示，预览设置变化时无需重挂。
      renderer.remember(block)
      markDirty({ fromTyping: true, kind: block.kind })
    },
    finalizeBlock(block) {
      blockText.finalize(block)
      refreshDirty()
    },
  })

  const modes = createDocumentModes({
    session, sourceEditor, renderer, parsing, history, focus,
    isLarge: large.isActive, closeFindBar, refreshDirty, notifyView,
  })
  const lifecycle = createDocumentLifecycle({
    session, contentEl, modes, large, parsing, refreshDirty, notifyView,
    beginMode: history.beginMode, focusBlock: focus.focusBlock,
  })

  // ── 正文的三种承载（见 documentSurface.ts）──
  // 读/写正文的功能一律走 surface()，不再按 sourceEditor.isActive() /
  // large.isActive() 各写各的分支——0.39.x 那批 bug 全是「某个功能忘了
  // 一个承载」。剩下的 isActive() 只属于承载自己的生命周期（挂载/卸载）。

  const blockSurface = createBlockSurface({
    session, contentEl, text: blockText, focus, operations, markDirty, render,
    flushParsing: parsing.flush,
    restoreBlocks: modes.restoreBlocks,
    scrollTo: id => renderer.getElement(id)?.scrollIntoView({ behavior: 'auto', block: 'center' }),
  })

  /** 源码档承载：正文在整篇 CM 里，块表只是切进来之前留着的旧物。 */
  const sourceSurface = createWholeDocumentSurface({
    kind: 'source',
    view: () => sourceEditor.getView(),
    text: () => sourceEditor.text(),
    saveText: () => sourceEditor.saveText(),
    isDirty: () => sourceEditor.isDirty(),
    markSaved: (snapshot) => {
      sourceEditor.markSaved(snapshot.text)
      // 未离开源码档前块表仍停在挂载时。回到挂载内容也可能与新磁盘基线不同。
      rebaseBlocks(session, snapshot)
    },
    revealFind: (hits, current) => sourceEditor.revealFind(hits, current),
    clearFind: () => sourceEditor.clearFind(),
    restoreWhole: (raw) => {
      // 还在源码档：就地换内容，别卸载重挂（那会连撤销栈一起换掉）。
      sourceEditor.replaceAll(raw)
      return true
    },
  })

  /** 大文件档承载：整篇裸 CM，不解析、不建块。 */
  const largeSurface = createWholeDocumentSurface({
    kind: 'large',
    view: () => large.getView(),
    text: () => large.largeText(),
    saveText: () => large.saveText(),
    isDirty: () => large.isDirty(),
    markSaved: (snapshot) => large.markSaved(sameVersion(session, snapshot)),
    revealFind: (hits, current) => large.revealFind(hits, current),
    clearFind: () => large.clearFind(),
    // 大文件档不支持切档撤销：正文太大，不存整篇快照。
    restoreWhole: () => false,
  })

  /** 正文当前住在哪个承载——读/写正文的功能操作只走这一个分派点。 */
  function surface(): DocumentSurface {
    return large.isActive() ? largeSurface : sourceEditor.isActive() ? sourceSurface : blockSurface
  }

  /** 块 DOM 现在挂在 #content 里。源码档 / 大文件档都是整篇一个 CM，块不画。 */
  function blocksMounted(): boolean {
    return surface().kind === 'blocks'
  }

  function markDirty(opts?: { fromTyping?: boolean; kind?: string }) {
    session.revision++
    refreshDirty('edit', opts)
  }

  function refreshDirty(
    reason: 'edit' | 'save' | 'refresh' = 'refresh',
    opts?: { fromTyping?: boolean; kind?: string },
  ) {
    // 编辑可能增删标题、改级别或改文字（分裂/合并会换 id），
    // 大纲不重建就会指着一批不存在的块——表现为高亮消失、点击无反应。
    // 段落打字只改 raw，签名不会变，不必每键扫 50 个标题。
    if (!opts?.fromTyping || outlineNeedsRefresh(opts.kind, false)) notifyView('refreshOutline')
    session.dirty = surface().isDirty()
    // 显隐交给样式（html.dirty .dirty-dot），这里只翻一个类，避免两处真相
    document.documentElement.classList.toggle('dirty', session.dirty)
    if (reason !== 'refresh') for (const listener of contentListeners) listener()
    notifyView('onDirty')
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
    if (document.querySelector('.find-bar')) {
      document.querySelector<HTMLInputElement>('.find-input')?.focus()
      return
    }
    // 整篇 CM（源码档 / 大文件档）走它的源码查找：装饰 + 上一个/下一个，不做替换。
    const target = surface().findTarget()
    if (!target) {
      // 整篇 CM 还没挂上：查找等挂载之后再说。
      showToast(t('findLargeUnavailable'))
      return
    }
    findBar(target)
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
    getCmView: () => sourceEditor.getView() ?? focus.getView(),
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
    insertImageMarkdownAtCaret,
    replaceInDocument: (find, replacement) => surface().replaceText(find, replacement),
    openFind,
    undo: history.undo,
    redo: history.redo,
    operations,
    isSourceMode: sourceEditor.isActive,
    sourcePlainText: () => (sourceEditor.isActive() ? sourceEditor.text() : null),
  }
}
