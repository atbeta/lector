import type { BlockView } from '@lector/core'
import type { DocumentSession } from './documentSession.ts'
import type { ViewMode } from './viewMode.ts'
import { createMdastRenderer } from './mdastHtml.ts'
import { createBlockPaintCache, type PreviewSettings } from './blockPaint.ts'
import { createCodePreviews } from './codePreview.ts'
import { createBlockElements } from './blockElements.ts'
import { createBlockLayout } from './blockLayout.ts'
import { createBlockRenderSchedule } from './blockRenderSchedule.ts'
import { createScrollAnchor } from './scrollAnchor.ts'
import { markWideTables } from './wideTable.ts'
import { createOffscreenShells } from './offscreenShells.ts'

interface BlockRenderHost {
  contentEl: HTMLElement
  session: Readonly<Pick<DocumentSession, 'blocks' | 'source' | 'focusedId'>>
  settings: PreviewSettings
  getViewMode(): ViewMode
  blocksMounted(): boolean
  mountFocused(el: HTMLElement, host: HTMLElement, block: BlockView): void
  onBlockPaint?(el: HTMLElement): void
  onShellsDone(): void
}

/** 持有块元素、绘制缓存与异步绘制任务。聚焦块内的编辑器和撤销历史归调用方。 */
export function createBlockRenderer(host: BlockRenderHost) {
  const { contentEl, session, getViewMode, blocksMounted, mountFocused } = host
  const html = createMdastRenderer(host.settings)
  const lastPaint = createBlockPaintCache(() => session.focusedId, host.settings)
  const code = createCodePreviews(getViewMode)
  const layout = createBlockLayout(contentEl, code.whenIdle)
  const captureAnchor = createScrollAnchor(contentEl)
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
    prepareShell: (el, block) => elements.prepareShell(el, block),
    isFocused: block => block.id === session.focusedId,
    paintBlock,
    onShellsDone: host.onShellsDone,
  })
  const elements = createBlockElements({
    contentEl, code, mountFocused,
    renderBlockHtml: html.renderBlockHtml,
    invalidateLayout: layout.invalidate,
    release(id, el) {
      shells.release(el)
      lastPaint.delete(id)
    },
  })
  const schedule = createBlockRenderSchedule({
    session, html, shells, elements, cache: lastPaint, blocksMounted, paintBlock,
    settleLayout: () => layout.settle(getViewMode()),
  })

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

  function forget(id: string) {
    elements.forget(id)
    invalidateBlockIndex()
  }

  function stop() {
    schedule.cancel()
    layout.detach()
    invalidateBlockIndex()
  }

  function detach() {
    stop()
    elements.detach()
  }

  function reset() {
    stop()
    elements.reset()
    html.reset()
    lastPaint.clear()
  }

  /** 只重画一块。聚焦/失焦走这条，避免整篇 render() 先 await 公式再按文档序重画上一块。 */
  function paintBlock(block: BlockView): void {
    // 块 DOM 不挂的档不画块：早退且不写 lastPaint，否则回来时以为画过了。
    if (!blocksMounted()) return
    const el = elements.get(block.id)
    if (!el) return
    if (lastPaint.isCurrent(block)) return
    const restore = shells.has(el) ? captureAnchor(el) : undefined
    el.style.minHeight = ''
    el.style.containIntrinsicSize = ''
    shells.release(el)
    elements.paint(el, block, block.id === session.focusedId)
    const paint = lastPaint.remember(block)
    markWideTables(el)
    host.onBlockPaint?.(el)
    restore?.()

    // 分片尾部、屏外占位与刚失焦的块不一定走过整篇公式预热。只补当前这块，
    // 等待期间换表、改正文、切档或重新聚焦都不能让旧结果动 DOM。
    if (block.id !== session.focusedId && block.kind !== 'pending' && block.raw.includes('$')) {
      const mdast = block.mdast
      void html.preRenderMath([block])?.then(() => {
        if (block.id === session.focusedId || findBlock(block.id) !== block ||
          block.mdast !== mdast || !lastPaint.owns(block.id, paint)) return
        lastPaint.delete(block.id)
        if (blocksMounted()) paintBlock(block)
      })
    }
  }

  function configure(settings: PreviewSettings): boolean {
    layout.invalidate()
    html.configure(settings)
    return lastPaint.configure(settings)
  }

  return {
    render: schedule.render, appendParsed: schedule.appendParsed,
    paintBlock, configure, forget, detach, reset,
    findBlock,
    getElement: elements.get,
    remember: lastPaint.remember,
    invalidateBlock: lastPaint.delete,
    invalidatePreviews: lastPaint.clear,
    yieldDelay: shells.yieldDelay,
  }
}
