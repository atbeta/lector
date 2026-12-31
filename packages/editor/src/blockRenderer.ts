import { isWhitespaceGap, type BlockView } from '@lector/core'
import type { DocumentSession } from './documentSession.ts'
import type { ViewMode } from './viewMode.ts'
import { createMdastRenderer } from './mdastHtml.ts'
import { mdastHasLinkReference } from './markdownReferences.ts'
import { iconSvg } from './icons.ts'
import { t } from './i18n.ts'
import { decorateCodeBlock, teardownCodePreview, whenCodePreviewIdle } from './codePreview.ts'
import { headingDepth } from './outlineModel.ts'
import { applyKeyedChildren } from './reconcile.ts'
import { createBlockPaintCache, type PreviewSettings } from './blockPaint.ts'
import { scrollAnchorDelta, shouldAdjustScrollAnchor } from './scrollAnchor.ts'
import { tableScrollsInColumn } from './wideTable.ts'
import { createOffscreenShells } from './offscreenShells.ts'

interface BlockRenderHost {
  contentEl: HTMLElement
  session: Readonly<Pick<DocumentSession, 'blocks' | 'source' | 'focusedId'>>
  settings: PreviewSettings
  getViewMode(): ViewMode
  blocksMounted(): boolean
  mountFocused(el: HTMLElement, host: HTMLElement, block: BlockView): void
  onShellsDone(): void
}

/** 持有块元素、绘制缓存与异步绘制任务。聚焦块内的编辑器和撤销历史归调用方。 */
export function createBlockRenderer(host: BlockRenderHost) {
  const { contentEl, session, getViewMode, blocksMounted, mountFocused } = host
  const blocksEl = new Map<string, HTMLElement>()
  const html = createMdastRenderer(host.settings)
  const lastPaint = createBlockPaintCache(() => session.focusedId, host.settings)
  let generation = 0
  // 窗口变化会改 #content 的外框。阅读列宽、字号只改根节点的样式，外框不动，
  // 所以两处都要重测可见表格。滚动本身不改栏宽。
  let tableMeasureFrame = 0
  const scheduleTableMeasure = () => {
    if (tableMeasureFrame) return
    tableMeasureFrame = requestAnimationFrame(() => {
      tableMeasureFrame = 0
      measureNearTables()
    })
  }
  const tableObserver = new ResizeObserver(scheduleTableMeasure)
  tableObserver.observe(contentEl)
  const columnObserver = new MutationObserver(scheduleTableMeasure)
  columnObserver.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['style', 'class', 'data-reading-theme'],
  })
  /** 见 scrollAnchor.ts：有原生 anchoring 就别再改 scrollTop。 */
  const manualScrollAnchor = shouldAdjustScrollAnchor(
    typeof CSS !== 'undefined' && typeof CSS.supports === 'function' && CSS.supports('overflow-anchor', 'auto'),
  )
  const blockIndex = new Map<string, BlockView>()
  let indexedBlocks: BlockView[] | null = null
  let indexedCount = 0
  const shells = createOffscreenShells({
    contentEl,
    blockCount: () => session.blocks.length,
    hasPending: () => session.blocks.some((b) => b.kind === 'pending'),
    blockAt: (index) => session.blocks[index],
    findBlock,
    cache: lastPaint,
    teardownPreview: teardownCodePreview,
    applyMeta: applyBlockMeta,
    paintBlock,
    onShellsDone: host.onShellsDone,
  })

  let containGen = 0
  /**
   * 块集合变过没有（新块 / 删块 / 换文档）。
   *
   * content-visibility 是**布局模式**，摘掉再挂上会让同一批块在「塌边距 / 不塌边距」
   * 两种高度之间跳一帧。实测（1280×820、内置样例）：摘掉那一帧整篇 scrollHeight
   * 1538→1474，被点那块在屏幕上抖 5.4px，屏幕外没渲染过的块还会从「4.5em 估高」
   * 掉回真实高度（69→1px）。勾选任务项正是踩在这上面。
   *
   * 所以只有块集合真的变了才值得走这一趟；改内容（勾选、改字、撤销块的编辑）就地
   * 重画就够了——被改的那块就在眼前，高度是实时量的，不必让整篇按另一种模式重估一遍。
   */
  let containStale = true
  /** 上次走测量那趟时是哪个档（content-visibility 只作用于阅读档）。 */
  let containMode = ''

  /** 首屏（含 mermaid）量完真实高度后再开 content-visibility，大纲位置才不会漂。 */
  function scheduleBlockContainment(): void {
    // 已经在 contain 态、块集合又没变：这套布局就是量准过的，再摘一次只会白抖一下
    if (!containStale && contentEl.classList.contains('blocks-cv')) return
    contentEl.classList.remove('blocks-cv')
    const gen = ++containGen
    containStale = false
    void whenCodePreviewIdle()
      .then(
        () =>
          new Promise<void>((resolve) => {
            requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
          }),
      )
      .then(() => {
        if (gen !== containGen || !session.source || !blocksMounted()) return
        contentEl.classList.add('blocks-cv')
      })
  }

  function invalidateBlockIndex(): void {
    indexedBlocks = null
    blockIndex.clear()
  }

  function findBlock(id: string): BlockView | undefined {
    if (indexedBlocks !== session.blocks || indexedCount !== session.blocks.length) {
      blockIndex.clear()
      for (const block of session.blocks) blockIndex.set(block.id, block)
      indexedBlocks = session.blocks
      indexedCount = session.blocks.length
    }
    return blockIndex.get(id)
  }

  function appendParsed(paint: BlockView[]): void {
    if (!blocksMounted()) return
    paintFresh(paint)
    // 定义表变了只重画含引用的块。每片都重画全部已挂载块是 O(片数 × 块数)。
    if (html.addLinkDefinitions(paint)) {
      for (const block of session.blocks) {
        if (block.id === session.focusedId || !lastPaint.has(block.id)) continue
        if (!mdastHasLinkReference(block.mdast)) continue
        lastPaint.delete(block.id)
        paintBlock(block)
      }
    }
  }

  function elementFor(block: BlockView): HTMLElement {
    let el = blocksEl.get(block.id)
    if (!el) {
      el = createBlockEl(block)
      blocksEl.set(block.id, el)
      containStale = true
    }
    return el
  }

  function paintFresh(blocks: BlockView[]): void {
    if (blocks.length === 0) return
    const pendingAt = session.blocks.findIndex(b => b.kind === 'pending')
    const end = pendingAt < 0 ? session.blocks.length : pendingAt
    const start = end - blocks.length
    // 绝大多数时间片只在尾部追加。文末定义可能让解析器回头替换文首的引用块，
    // 只有这时才按整张块表对齐 DOM，保留未变的预览与聚焦块。
    const appendOnly = blocks.every((block, i) => block === session.blocks[start + i])
    const pendingEl = blocksEl.get('pending')
    const anchor = pendingEl?.parentNode === contentEl ? pendingEl : null
    const drawBatch = shells.drawThisBatch(blocks.length)
    if (!appendOnly) applyKeyedChildren(contentEl, session.blocks.map(elementFor))
    for (const block of blocks) {
      const el = elementFor(block)
      if (appendOnly) contentEl.insertBefore(el, anchor)
      const draw = block.kind === 'pending' || block.id === session.focusedId || drawBatch
      if (draw) {
        paintBlock(block)
      } else {
        shells.queue(el, block)
      }
    }
    if (pendingAt >= 0) paintBlock(session.blocks[pendingAt]!)
  }

  function forget(id: string): void {
    const el = blocksEl.get(id)
    if (el) {
      shells.release(el)
      teardownCodePreview(el)
      el.remove()
      blocksEl.delete(id)
      containStale = true
    }
    lastPaint.delete(id)
    invalidateBlockIndex()
  }

  function cancelRender(): void {
    generation++
    containGen++
    containStale = true
    shells.reset()
    invalidateBlockIndex()
  }

  /** 临时离开块档只摘下元素，保留已画好的预览。 */
  function detach(): void {
    cancelRender()
    for (const el of blocksEl.values()) el.remove()
  }

  /** 换文档时连同被源码档摘下的预览也一起释放。 */
  function reset(): void {
    detach()
    for (const block of session.blocks) {
      if (block.kind !== 'code') continue
      const el = blocksEl.get(block.id)
      if (el) teardownCodePreview(el)
    }
    html.reset()
    blocksEl.clear()
    lastPaint.clear()
    contentEl.classList.remove('blocks-cv')
  }

  /** 首屏画完即可返回。只有当前轮次的全部占位挂完，才通知调用方继续解析。 */
  async function render(onSettled: () => void): Promise<void> {
    const ticket = ++generation
    const current = () => ticket === generation && !!session.source && blocksMounted()
    const finish = () => {
      if (current()) onSettled()
    }
    // 小文档先预热公式，长文档只为实际进入视口的块渲染公式。
    const deferred = shells.deferring()
    if (!deferred) await html.preRenderMath(session.blocks)
    if (!current()) return
    // 定义一变，只有引用它的预览需要重画，正在输入的 CM 不能被拆掉。
    if (html.setLinkDefinitions(session.blocks)) {
      for (const block of session.blocks) {
        if (block.kind !== 'pending' && block.id !== session.focusedId && block.raw.includes('[')) {
          lastPaint.delete(block.id)
        }
      }
    }
    const desired = session.blocks.map(elementFor)
    const seen = new Set(session.blocks.map(block => block.id))
    for (const id of blocksEl.keys()) {
      if (!seen.has(id)) forget(id)
    }
    const mode = getViewMode()
    // content-visibility 只在阅读档生效（见 chrome.css）：档位一变，「contain 态现在
    // 长什么样」就换了一套，得重新量一遍——否则切回阅读档时屏幕外的块还在用估高。
    if (mode !== containMode) {
      containMode = mode
      containStale = true
    }
    if (deferred) {
      shells.paintViewport(desired, blocksEl.get('pending') ?? null)
      scheduleBlockContainment()
      shells.mountRest(desired, current, finish)
      return
    }
    // 超过屏外占位阈值的文档已在上面处理，剩下的小文档一次画完。
    applyKeyedChildren(contentEl, desired)
    for (const block of session.blocks) paintBlock(block)
    scheduleBlockContainment()
    finish()
  }

  /** 只重画一块。聚焦/失焦走这条，避免整篇 render() 先 await 公式再按文档序重画上一块。 */
  function paintBlock(block: BlockView): void {
    // 块 DOM 不挂的档不画块：早退且不写 lastPaint，否则回来时以为画过了。
    if (!blocksMounted()) return
    const el = blocksEl.get(block.id)
    if (!el) return
    if (lastPaint.isCurrent(block)) return
    // 占位块的估高和真实高度往往对不上。只补偿「整块还在视口顶边之上」的那一段，
    // 人正在看的块长高就留在眼前。
    const wasShell = shells.has(el)
    const before = wasShell ? el.getBoundingClientRect() : null
    const viewportTop = before ? contentEl.getBoundingClientRect().top : 0
    el.style.minHeight = ''
    el.style.containIntrinsicSize = ''
    shells.release(el)
    renderBlockContent(el, block)
    // 必须在 renderBlockContent 之后：它每轮 replaceChildren 会把子节点清掉
    appendBlockChrome(el, block)
    lastPaint.remember(block)
    // 分片尾部、屏外占位与刚失焦的块不一定走过整篇公式预热。只补当前这块，
    // 等待期间换表、改正文、切档或重新聚焦都不能让旧结果动 DOM。
    if (block.id !== session.focusedId && block.kind !== 'pending' && block.raw.includes('$')) {
      const mdast = block.mdast
      void html.preRenderMath([block])?.then(() => {
        if (block.id === session.focusedId || findBlock(block.id) !== block ||
          block.mdast !== mdast || !lastPaint.has(block.id)) return
        lastPaint.delete(block.id)
        if (blocksMounted()) paintBlock(block)
      })
    }
    if (before && before.bottom <= viewportTop + 1) anchorShellAbove(el, before, viewportTop)
    markWideTables(el)
  }

  /**
   * 视口上方的块可能正被 content-visibility 跳过，直接量到的还是估高。
   * 先强制排版，再把真实高度写回 contain-intrinsic-size：跳过绘制时滚动高度才站得住。
   */
  function anchorShellAbove(el: HTMLElement, before: DOMRect, viewportTop: number): void {
    el.style.contentVisibility = 'visible'
    const newHeight = el.getBoundingClientRect().height
    el.style.contentVisibility = ''
    if (newHeight > 0) el.style.containIntrinsicSize = `auto ${newHeight}px`
    // 默认 overflow-anchor 已经按视口上方的高度差补过 scrollTop。
    // 只有它被关掉时才走 scrollAnchorDelta，避免补两次。
    if (!manualScrollAnchor) return
    const delta = scrollAnchorDelta({
      blockTop: before.top,
      blockBottom: before.bottom,
      viewportTop,
      oldHeight: before.height,
      newHeight,
    })
    if (delta !== 0) contentEl.scrollTop = Math.max(0, contentEl.scrollTop + delta)
  }

  /**
   * 表比阅读栏宽，就在栏内横滑。
   * 外框不超过设置的最大行宽，不借两侧留白——借出去会占满整行，末列还会被裁掉。
   */
  function markWideTables(el: HTMLElement): void {
    const wraps = el.querySelectorAll<HTMLElement>('.table-wrap')
    if (wraps.length === 0) return
    const column = el.clientWidth
    for (const wrap of wraps) {
      const table = wrap.querySelector('table')
      if (!table) {
        wrap.classList.remove('is-wide', 'is-scroll')
        continue
      }
      // 先摘掉旧的突出再量。类还在时表格被拉出栏宽，量出来的宽度就再也回不去。
      wrap.classList.remove('is-wide', 'is-scroll')
      wrap.classList.toggle('is-scroll', tableScrollsInColumn(table.scrollWidth, column))
    }
  }

  /** 栏宽变化后，只重量视口附近的表，避免把屏外表格整篇强制排版。 */
  function measureNearTables(): void {
    const view = contentEl.getBoundingClientRect()
    if (view.height <= 0) return
    const margin = view.height
    for (const el of contentEl.querySelectorAll<HTMLElement>(':scope > .block')) {
      if (!el.querySelector('.table-wrap')) continue
      const rect = el.getBoundingClientRect()
      if (rect.bottom < view.top - margin || rect.top > view.bottom + margin) continue
      markWideTables(el)
    }
  }

  function applyBlockMeta(el: HTMLElement, block: BlockView) {
    el.dataset.kind = block.kind
    // 把块 id 写进 DOM：大纲行、测试、排障都要能自证「这一行指的是哪个块」。
    // 曾经出现过大纲行指着已被替换的旧 id 的情况（表现为高亮消失、点击无反应），
    // 没有这个属性就只能靠猜。
    el.dataset.blockId = block.id
    const depth = headingDepth(block)
    if (depth != null) el.dataset.depth = String(depth)
    else delete el.dataset.depth
  }

  function createBlockEl(block: BlockView): HTMLElement {
    const el = document.createElement('div')
    el.className = 'block'
    el.dataset.blockId = block.id
    applyBlockMeta(el, block)
    if (isWhitespaceGap(block)) el.classList.add('gap')
    return el
  }

  /**
   * 块的边界指示器（完整理由见 chrome.css 的「块指示器」段）。两个节点都挂，
   * 由样式按 `html[data-mode]` 决定哪一个上场——**每档只出一样东西**：
   *   - 轨道：只读档。那里没有衬底、没有左边线、也没有把手，边界只有它说。
   *   - 把手：编辑档。把右键那份块菜单显性化（此前只能靠右键猜出来）。
   * 用样式而不是渲染时判断，切档才不用重渲染整篇块。
   *
   * 每轮渲染重建，不维护第二份「把手表」：renderBlockContent 会 replaceChildren，
   * 那种平行 Map 迟早和 blocksEl 走岔（换文件、块被删时要各清一次，漏一处就是幽灵节点）。
   */
  function appendBlockChrome(el: HTMLElement, block: BlockView): void {
    // 段间空白缝（.gap）零高、pointer-events:none：没有表面，也没有「一块」可言
    if (isWhitespaceGap(block) || block.kind === 'pending') return

    const rail = document.createElement('div')
    rail.className = 'block-rail'
    rail.setAttribute('aria-hidden', 'true')
    el.appendChild(rail)

    // 把手只在「点得开菜单」的块上长出来：unknown 是解析不出内容的降级块（见 core/parse.ts
    // 的尾部残余兜底），它没有块菜单。有把手却点了没反应，比没有把手更糟——
    // 把手出现本身就该是「这里有菜单」的承诺。
    if (block.kind === 'unknown') return

    const handle = document.createElement('button')
    handle.type = 'button'
    handle.className = 'block-handle'
    // 不进 Tab 序：一篇文档几百个块，逐个 Tab 过去等于键盘不可用。
    // 块菜单本身还有右键和（将来的）快捷键这两条路。
    handle.tabIndex = -1
    handle.setAttribute('aria-label', t('blockActions'))
    handle.innerHTML = iconSvg('grip', 16)
    el.appendChild(handle)
  }

  function renderBlockContent(el: HTMLElement, block: BlockView) {
    teardownCodePreview(el)
    if (block.kind === 'pending') {
      // 不把未解析的尾巴画成源码：那可能是好几 MB 的文本。
      el.className = 'block'
      applyBlockMeta(el, block)
      el.replaceChildren()
      return
    }
    if (isWhitespaceGap(block)) {
      el.className = 'block gap'
      el.replaceChildren()
      return
    }
    applyBlockMeta(el, block)
    el.classList.remove('gap')
    el.classList.toggle('focused', block.id === session.focusedId)
    const focus = block.id === session.focusedId
    el.replaceChildren()
    if (focus) {
      const editorEl = document.createElement('div')
      editorEl.className = 'cm-host'
      applyBlockMeta(editorEl, block)
      el.appendChild(editorEl)
      mountFocused(el, editorEl, block)
    } else {
      const preview = document.createElement('div')
      preview.className = 'preview reading-prose'
      preview.innerHTML = html.renderBlockHtml(block.mdast, block.raw)
      el.appendChild(preview)
      if (block.kind === 'code') decorateCodeBlock(preview, getViewMode)
    }
  }

  function configure(settings: PreviewSettings): boolean {
    containStale = true
    html.configure(settings)
    return lastPaint.configure(settings)
  }

  return {
    render, paintBlock, appendParsed, configure, forget, detach, reset,
    findBlock,
    getElement: (id: string) => blocksEl.get(id),
    remember: lastPaint.remember,
    invalidateBlock: lastPaint.delete,
    invalidatePreviews: lastPaint.clear,
    yieldDelay: shells.yieldDelay,
  }
}
