/** 视口上方的占位块换成真实高度时，scrollTop 要补上的像素。 */

export interface ScrollAnchorBox {
  blockTop: number
  blockBottom: number
  viewportTop: number
  oldHeight: number
  newHeight: number
}

/**
 * 整块都在阅读区顶边之上才补偿。
 * 跨过顶边、或还在视口里的块，长高发生在人正在看的地方，画面不该被拽走。
 * 1px 容差吃掉亚像素取整。
 */
export function scrollAnchorDelta(box: ScrollAnchorBox): number {
  if (box.blockBottom > box.viewportTop + 1) return 0
  return box.newHeight - box.oldHeight
}

/**
 * 有 overflow-anchor 时浏览器已经补过 scrollTop，再补会把正文推上去。
 * WebKit 在 Safari 27 之前没有这个属性，那时才手工补。
 */
export function shouldAdjustScrollAnchor(supportsOverflowAnchor: boolean): boolean {
  return !supportsOverflowAnchor
}

/** 占位还在时记录高度。只在整块处于视口上方时才需要强制布局和补偿。 */
export function createScrollAnchor(
  contentEl: HTMLElement,
  native = globalThis.CSS?.supports?.('overflow-anchor', 'auto') ?? false,
) {
  return function capture(el: HTMLElement): (() => void) | undefined {
    const before = el.getBoundingClientRect()
    const viewportTop = contentEl.getBoundingClientRect().top
    if (before.bottom > viewportTop + 1) return

    return () => {
      // content-visibility 跳过布局时仍会读到估高，先强制测量再记住实际高度。
      const visibility = el.style.contentVisibility
      el.style.contentVisibility = 'visible'
      const newHeight = el.getBoundingClientRect().height
      el.style.contentVisibility = visibility
      if (newHeight > 0) el.style.containIntrinsicSize = `auto ${newHeight}px`
      if (!shouldAdjustScrollAnchor(native)) return
      const delta = scrollAnchorDelta({
        blockTop: before.top,
        blockBottom: before.bottom,
        viewportTop,
        oldHeight: before.height,
        newHeight,
      })
      if (delta !== 0) contentEl.scrollTop = Math.max(0, contentEl.scrollTop + delta)
    }
  }
}
