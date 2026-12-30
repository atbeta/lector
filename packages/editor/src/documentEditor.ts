import {
  createSourceDocument,
  serialize,
  definitionsFromBlocks,
  markMdastFresh,
  markMdastStale,
  type BlockView,
  type DefinitionSet,
} from '@lector/core'
import type { EditorView } from '@codemirror/view'
import { createEditorHistory } from './editorHistory.ts'
import { createFocusedBlock } from './focusedBlock.ts'
import { setCurrentMdPath } from './asset.ts'
import { findBar, closeFindBar, refreshFindBar } from './findBar.ts'
import { replaceFind } from './findMatch.ts'
import { showToast } from './feedback.ts'
import { outlineNeedsRefresh } from './outlineModel.ts'
import { createBlockRenderer } from './blockRenderer.ts'
import { createProgressiveParse } from './progressiveParse.ts'
import type { PreviewSettings } from './blockPaint.ts'
import { previewSettings } from './previewSettings.ts'
import { mdastForEditedBlock, mdastNeedsReparse, parsedSource } from './mdastSync.ts'
import { createFileDocument, type FileDocument } from './documentFile.ts'
import { captureBlockSave, rebaseBlocks, refreshBlockDirty } from './blockBaseline.ts'
import { openBlockTable, rebuildBlockTable } from './blockTable.ts'
import { t } from './i18n.ts'
import {
  createDocumentSession, documentVersion, resetSession, sameVersion,
  type DocumentSession, type SaveSnapshot,
} from './documentSession.ts'
import type { CaretIntent } from './caretNavigation.ts'
import { createBlockOperations, type BlockOperations } from './blockOperations.ts'
import { createLargeDocument } from './largeDocument.ts'
import { createSourceEditor } from './sourceDocument.ts'
import { createWholeDocumentSurface, type DocumentSurface } from './documentSurface.ts'
import { createViewMode, type ViewMode } from './viewMode.ts'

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
  /**
   * 每块 mdast 是从哪段原文解析的。
   * dirty 不能当这个信号：改完又改回磁盘原文时 dirty 是 false，树还是中间那一版。
   */
  const parsedRaw = new Map<string, string>()

  const large = createLargeDocument({
    contentEl,
    getSourceText: () => session.source?.text ?? '',
    onDirty: () => markDirty(),
    onScroll: () => notifyView('scheduleRecordPosition'),
    onWordsReady: () => notifyView('onStatus'),
  })

  const { getViewMode, setViewMode } = createViewMode({
    isLarge,
    defocus: () => focus.defocus(),
    render,
    onChange: () => notifyView('onModeChange'),
  })

  const sourceEditor = createSourceEditor({
    contentEl,
    onDocChanged: () => markDirty(),
    onScroll: () => notifyView('scheduleRecordPosition'),
    onUndoFallback: () => history.undoFallback(),
    onRedoFallback: () => history.redoFallback(),
  })

  const renderer = createBlockRenderer({
    session, contentEl, getViewMode, blocksMounted,
    mountFocused: (el, host, block) => focus.mountFocused(el, host, block),
    settings: previewSettings(),
    onForget: id => parsedRaw.delete(id),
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
    session,
    markDirty: () => markDirty(),
    render: () => render(),
    focusBlock: (id, intent) => focus.focusBlock(id, intent),
    forgetBlockViews: removed => focus.forgetBlockViews(removed),
    focusAfterStructuralEdit: (id, intent) => focus.focusAfterStructuralEdit(id, intent),
    insertImageMarkdownAtCaret: (md) => insertImageMarkdownAtCaret(md),
    onUndo: (label) => showToast(label),
    // 拆块 / 插图会往块表里塞 end 为 0 的新块。解析没完时先排空，避免把占位块的尾巴算成整篇。
    beforeStructuralEdit: parsing.flush,
    getDefinitions: () => sessionDefs(),
    // 切档撤销的落点：把整篇换成给定正文。当前在哪一档就走哪一档的承载。
    replaceWholeDocument: (raw) => restoreWholeDocument(raw),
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
    syncBlockText, finalizeBlock, markDirty, render,
  })

  // ── 正文的三种承载（见 documentSurface.ts）──
  // 读/写正文的功能一律走 surface()，不再按 sourceEditor.isActive() /
  // large.isActive() 各写各的分支——0.39.x 那批 bug 全是「某个功能忘了
  // 一个承载」。剩下的 isActive() 只属于承载自己的生命周期（挂载/卸载）。

  /** 块档承载：正文是块表，编辑面是聚焦块的 CM。 */
  const blockSurface: DocumentSurface = {
    kind: 'blocks',
    text: () => session.blocks.map((b) => b.raw).join(''),
    saveText: () => serialize(session.blocks),
    isDirty: () => refreshBlockDirty(session),
    captureSave: version => captureBlockSave(session, version),
    markSaved: (snapshot) => rebaseBlocks(session, snapshot),
    wholeView: () => null,
    scroller: () => contentEl,
    insertAtCaret: (md) => {
      const view = focus.getView()
      if (view) {
        const pos = view.state.selection.main.head
        view.dispatch({
          changes: { from: pos, insert: md },
          selection: { anchor: pos + md.length },
        })
        return
      }
      operations.appendImageParagraph(md)
    },
    replaceText: (find, replacement) => {
      const view = focus.getView()
      if (view) {
        const at = view.state.doc.toString().indexOf(find)
        if (at >= 0) {
          view.dispatch({ changes: { from: at, to: at + find.length, insert: replacement } })
          return true
        }
      }
      const block = session.blocks.find((b) => b.raw.includes(find))
      if (!block) return false
      operations.setBlockRaw(block, block.raw.replace(find, replacement))
      void render()
      return true
    },
    findTarget: () => ({
      getBlocks: () => session.blocks,
      replaceInBlock: (id, from, to, all, opts) => {
        const b = session.blocks.find((x) => x.id === id)
        if (!b) return
        // 统一替换器：与计数、高亮共用同一套匹配规则（字符串 / 全词 / 正则）
        b.raw = replaceFind(b.raw, from, to, opts, all)
        b.dirty = b.raw !== session.originals.get(id)
        reparseBlock(b, b.raw)
        focus.invalidate(id)
        markDirty()
        render()
      },
      // 瞬时跳转：refresh() 会对多个命中块连续 scrollTo，smooth 动画互相
      // 打断很乱；单次跳转长距离也要滑 1s+。与 findHighlight 同一取舍。
      scrollTo: (id) => renderer.getElement(id)?.scrollIntoView({ behavior: 'auto', block: 'center' }),
    }),
    undoHistory: focus.undoHistory,
    redoHistory: focus.redoHistory,
    restoreWhole: (raw) => {
      focus.release(false)
      renderer.detach()
      replaceBlockTable(raw)
      markDirty()
      void render()
      return true
    },
  }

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

  /** 当前正文的滚动容器：普通档是 #content，整篇 CM（源码档 / 大文件档）是自己的滚动层。 */
  function activeScroller(): HTMLElement | null {
    return surface().scroller()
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

  function sessionDefs(): DefinitionSet {
    return definitionsFromBlocks(session.blocks)
  }

  function loadSession(path: string, raw: string, mtimeMs = Date.now(), byteLen?: number) {
    const source = createSourceDocument(path, raw, mtimeMs)
    resetDocumentState(source)
    // 大文件逃生舱：超预算就不解析、不建块，整篇交给一个裸 CM（见 largeDocument.ts）。
    // 字节数由壳给出（read_file 的 byte_len）；浏览器预览退回 Blob 大小。
    const bytes = byteLen ?? new Blob([raw]).size
    const text = source.text
    // 先做开解析前的廉价预检（字节上限 + 切不开的巨块）；过了才同步解析首屏，
    // 再按首屏密度投射全文块数。超过可交互预算就转纯文本，不必把几万块画进 DOM。
    const opened = large.configure(text, bytes) ? null : parsing.beginOpen(text)
    const emptyFocus = opened && !large.overBlockBudget(opened.blocks.length, opened.covered, text.length)
      ? openBlockTable(session, opened.blocks)
      : null
    history.beginMode(text)
    contentEl.innerHTML = ''
    contentEl.scrollTop = 0
    if (large.isActive()) {
      activateLargeMode()
    } else {
      activateIrMode(emptyFocus)
      // 首屏或源码档可能已暂停解析。调度器保留尾部任务，恢复后再启动。
      if (opened?.parser) {
        // 精确词数要等 mdast 齐全。先给一个后台近似值，状态行不必停在「解析中」。
        large.beginWordCount()
        parsing.start(opened.parser)
      }
    }
  }

  /** 大文件档：整篇裸 CM，锁在源码档，块渲染全部绕开。 */
  function activateLargeMode(): void {
    contentEl.classList.add('large-doc')
    document.documentElement.classList.add('large-file')
    void setViewMode('source')
    large.mountLargeDocument()
    large.showLargeFileBar()
    notifyView('resetOutline')
    notifyView('renderOutline')
    notifyView('restoreReadingPosition')
    // 复位脏点/保存按钮/状态行（换文档前的 dirty 类不能留着）
    refreshDirty()
  }

  /** 常规块 IR 档：首屏渲染 + 阅读位置 + 大纲。 */
  function activateIrMode(emptyFocus: string | null): void {
    render()
    refreshDirty()
    // 恢复上次的阅读位置。放在 render 之后：需要块已经进 DOM 才能滚到位。
    // 用 rAF 等一帧，避免和 render 的布局在同一帧里打架。
    notifyView('restoreReadingPosition')
    // 换文档后大纲要重建：标题变了（在 render() 之后，此时块元素才就绪）
    notifyView('renderOutline')
    // 空文档：进编辑档并把光标放进去。
    // 只合成空段落是不够的——空段落没有可见表面，阅读档里看不到也点不到，
    // 那还是"打不了字"；光标本身就是这里唯一需要的占位。
    // 用 rAF 等这一轮渲染落地再聚焦，否则可能拿到还没进 DOM 的块（表现为"点了没反应"）。
    if (emptyFocus) {
      void setViewMode('edit')
      const sessionId = session.sessionId
      requestAnimationFrame(() => {
        if (sessionId === session.sessionId && getViewMode() === 'edit') focus.focusBlock(emptyFocus)
      })
    }
    large.clearLargeFileBar()
  }

  /**
   * 把整篇换成给定正文——切档撤销的落点。
   *
   * 两条承载都要照顾：当前在整篇 CM 里就直接换内容；在块档里就重解析成块。
   * 换完立刻重算脏状态，状态行与保存按钮要跟着动。
   */
  function restoreWholeDocument(raw: string): void {
    // 换到哪一档就由哪一档的承载动手：源码档 replaceAll、块档重解析、
    // 大文件档不支持切档撤销（restoreWhole 恒 false，直接返回）。
    surface().restoreWhole(raw)
  }

  /** 源码档：拆掉块 DOM，挂上整篇 CM。块对象先留着，没改字切回去还能用。 */
  function ensureSourceView(): void {
    if (sourceEditor.isActive()) return
    focus.finalizeFocused()
    history.settleMode()
    history.discardBlockOps()
    focus.release(true)
    parsing.pause()
    renderer.detach()
    const text = session.dirty ? serialize(session.blocks) : (session.source?.text ?? '')
    // 判脏的基准是磁盘原文，不是刚挂上去的那份：源码档里挂的可能是块拼出来的脏文本。
    sourceEditor.mount(text, session.source?.text ?? '')
    // 源码档这一段从挂上去的正文算起。
    history.beginMode(text)
    notifyView('renderOutline')
  }

  /** 旧解析任务和结构撤销闭包都指向旧块对象。只有按 id 保存的预览和块内历史可以接回。 */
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

  /** 离开源码档。全文没变就沿用原来的块；变了才按整篇重解析。 */
  function commitSourceView(): void {
    if (!sourceEditor.isActive() || !session.source) return
    // 行尾按磁盘原文还原：CM 里只有 LF，直接拿它重解析块，
    // 混合换行的文件会整篇改字节（撞产品红线）。
    const text = sourceEditor.saveText()
    // 保存回执可能改变混合行尾。即便 CM 的 LF 文本相同，原文变化也要重建块表。
    const changed = text !== sourceEditor.mountedText()
    // 源码档这一段到此为止：必须在 destroy 之前结算，承载还在才取得到正文。
    history.settleMode()
    sourceEditor.destroy(true)
    if (!changed) {
      refreshDirty()
      // 正文没变，块表沿用——但大纲还停在源码档那句「不提供」上，得重画回来。
      // 不能只靠 outline.refresh()：它按标题签名判断，签名没变就不会重建。
      notifyView('renderOutline')
      return
    }
    replaceBlockTable(text)
    // 块表已换：块档新一段从这份正文算起。
    history.beginMode(text)
    // 块表换了，重算脏状态并让大纲跟上（源码档里改的标题到这里才落地）。
    refreshDirty()
  }

  function updatePreviewSettings(settings: PreviewSettings): void {
    const diagramsChanged = renderer.configure(settings)
    // 源码档只更新缓存判据。回到块档才画，整篇 CM 和撤销历史不受影响。
    if (!session.source || !blocksMounted()) return
    if (diagramsChanged) focus.refreshDiagram()
    void render()
    notifyView('renderOutline')
  }

  async function render() {
    // 大文件没有块：正文区由 mountLargeDocument 挂的整篇 CM 占据，
    // 任何走块渲染的路径（切档、markDirty 之后等）都必须绕开，否则会把 CM 清掉。
    if (large.isActive()) return
    // 源码档同样是整篇一个 CM。切进来才挂，切走才把文本交回块表。
    if (session.source && getViewMode() === 'source') {
      ensureSourceView()
      return
    }
    if (sourceEditor.isActive()) commitSourceView()
    // 没打开文档时 contentEl 归空态/加载态管（loadState.ts），这里没有块可渲染。
    // 不设防的话 applyKeyedChildren(contentEl, []) 会把空态 UI 整个抹掉——
    // 实际发生过：启动时主题从系统预判切到设置值触发 mermaid 重画（main.ts 的
    // notify → 250ms 后 render），空态闪一下就变白屏。
    if (!session.source) return
    // 暂停至当前轮绘制完成，包括分批挂载的屏外占位。
    parsing.pause()
    await renderer.render(parsing.resume)
  }

  /**
   * 把编辑器里的文本同步回块，并立刻重算脏状态。
   *
   * 打字时就调用，而不是等失焦：
   *   - 状态行的字数/小节数读的是块文本，失焦才同步等于「打字时数字不动」；
   *   - 「保存」按钮的可用性也读脏状态——打了半屏字按钮还是灰的，会被读成没响应。
   * 解析（mdast / kind）仍然留给失焦：那一步贵，且打字过程中没人需要新的大纲。
   * 改 raw 之前先记住这棵树的来源，否则删回原文后就分不清树过没过期。
   */
  function syncBlockText(block: BlockView, text: string): void {
    const from = parsedSource(parsedRaw, block.id, block.raw)
    const original = session.originals.get(block.id) ?? block.raw
    block.raw = text
    block.dirty = text !== original
    // 输入已在当前 CM 内显示，预览设置变化时不必再为同一次输入重挂。
    renderer.remember(block)
    // 删回磁盘原文时 dirty 变 false，树却还是加字那一版。状态行不能再信这棵树。
    if (from !== text) markMdastStale(block)
    else markMdastFresh(block)
    markDirty({ fromTyping: true, kind: block.kind })
  }

  function reparseBlock(block: BlockView, text: string): void {
    const next = mdastForEditedBlock(text, sessionDefs())
    block.mdast = next.mdast
    block.kind = next.kind
    parsedRaw.set(block.id, text)
    markMdastFresh(block)
  }

  function finalizeBlock(block: BlockView): void {
    // 每笔输入都已通过 syncBlockText 同步。失焦只结算解析，不能再用 CM 的 LF
    // 文本覆盖原文，否则光标路过一个混合行尾的块也会改动磁盘字节。
    const text = block.raw
    const from = parsedSource(parsedRaw, block.id, block.raw)
    // 只在树落后于当前原文时重解析。dirty 回答不了这件事：删回磁盘原文后它是 false。
    // 原文没变则不动，details 的 html 降级树要留在原地。
    if (mdastNeedsReparse(from, text)) reparseBlock(block, text)
    refreshDirty()
  }

  function insertImageMarkdownAtCaret(md: string) {
    surface().insertAtCaret(md)
  }

  /**
   * 正文里做一次纯文本替换（图片占位的 token → 最终 src 用）。
   * 这段文本可能住在三处：大文件的整篇 CM、聚焦块的 CM、普通块的 raw——按序找，
   * 命中才改并返回 true。用户趁异步把占位删了会返回 false，调用方放弃回写即可。
   * CM 路径走 dispatch（光标、撤销链、脏标记都走既有监听）；块路径复用 setBlockRaw。
   */
  function replaceInDocument(find: string, replacement: string): boolean {
    return surface().replaceText(find, replacement)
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

  /** 当前会把什么写回磁盘——与状态行的字数取自同一份文本。 */
  function allRawText(): string {
    return surface().text()
  }

  /**
   * 恢复草稿要记的正文。
   *
   * 与「保存会写什么」同源：源码档里正文在整篇 CM 里，块表是切进来之前的旧内容，
   * 拿块表拼草稿会把用户在源码档里的改动丢掉。
   */
  function draftText(): string {
    return surface().saveText()
  }

  function prepareSave(): DocumentSurface {
    const surf = surface()
    // 块档存盘前先收拢聚焦块：finalizeFocused 会关选中气泡这类交互件，
    // 有副作用就不能塞进 blocks.saveText——恢复草稿走定时器，不该碰它。
    if (surf.kind === 'blocks') focus.finalizeFocused()
    return surf
  }

  function captureSave(): SaveSnapshot {
    return prepareSave().captureSave(documentVersion(session))
  }

  function restoreDraft(raw: string): boolean {
    const source = session.source
    if (!source || session.dirty) return false
    // 恢复只替换正文，保留路径、磁盘原文、编码与 mtime。回到磁盘原文仍可判净。
    const draft = createSourceDocument(source.path, raw, source.mtimeMs)
    const text = source.newline === 'mixed' ? raw.slice(draft.hasBom ? 1 : 0) : draft.text
    return surface().restoreWhole(text)
  }

  function onSaved(snapshot: SaveSnapshot, pathChanged: boolean): void {
    if (pathChanged) {
      setCurrentMdPath(session.source?.path ?? null)
      // 相对图片以新路径为准，正在输入的 CM 不重挂。
      renderer.invalidatePreviews()
    }
    surface().markSaved(snapshot)
    if (blocksMounted()) {
      focus.preserveOnSave()
      void render()
    }
    refreshDirty('save')
  }

  function resetDocument(): void {
    resetDocumentState(null)
    refreshDirty()
  }

  /** 关闭、重载、打开都要使上一份正文的后台任务和编辑历史失效。 */
  function resetDocumentState(source: DocumentSession['source']): void {
    closeFindBar()
    focus.release(false)
    history.reset()
    parsing.reset()
    renderer.reset()
    large.destroy()
    large.deactivate()
    sourceEditor.destroy(false)
    parsedRaw.clear()
    resetSession(session, source)
    setCurrentMdPath(source?.path ?? null)
    large.clearLargeFileBar()
    contentEl.classList.remove('large-doc', 'source-doc')
    document.documentElement.classList.remove('large-file')
  }

  function getSession(): DocumentSession {
    return session
  }

  function getCmView(): EditorView | null {
    return sourceEditor.getView() ?? focus.getView()
  }

  function isLarge(): boolean {
    return large.isActive()
  }

  function getLargeInfo(): { bytes: number; totalLines: number; words: number | null } {
    return large.getInfo()
  }

  function getBlockElement(id: string): HTMLElement | undefined {
    return renderer.getElement(id)
  }

  return {
    getSession,
    getViewMode,
    setViewMode,
    subscribeView,
    getCmView,
    isLarge,
    getLargeInfo,
    activeScroller,
    getBlockElement,
    file: createFileDocument({
      session, loadSession, resetDocument, captureSave, onSaved, draftText, restoreDraft, onContentChange,
      canRecover: () => !isLarge(),
      onStatus: () => notifyView('onStatus'),
    }),
    render,
    updatePreviewSettings,
    focusBlock: focus.focusBlock,
    defocus: focus.defocus,
    finalizeFocused: focus.finalizeFocused,
    allRawText,
    insertImageMarkdownAtCaret,
    replaceInDocument,
    openFind,
    undo: history.undo,
    redo: history.redo,
    operations,
    isSourceMode: () => sourceEditor.isActive(),
    sourcePlainText: () => (sourceEditor.isActive() ? sourceEditor.text() : null),
  }
}
