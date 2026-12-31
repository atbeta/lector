// 长文的屏外占位。文档模型仍是块表；这里只决定「这一块现在画预览，还是先占一个高度」。
// 从 documentEditor 拆出来，是为了让会话、解析时间片和滚动调度不再写在同一个函数里。

import { isWhitespaceGap, type BlockView } from '@lector/core'
import type { BlockPaintCache } from './blockPaint.ts'

/** 超过这么多块，或尾巴还在解析：屏外只占位。 */
export const DEFER_PAINT_BLOCKS = 400
/** 占位块每批挂这么多个。没有 HTML，一批可以比完整绘制大。 */
const SHELL_BATCH = 800

export interface OffscreenShellHost {
  contentEl: HTMLElement
  blockCount(): number
  hasPending(): boolean
  blockAt(index: number): BlockView | undefined
  findBlock(id: string): BlockView | undefined
  cache: BlockPaintCache
  isFocused(block: BlockView): boolean
  prepareShell(el: HTMLElement, block: BlockView): void
  paintBlock(block: BlockView): void
  /** 占位全部挂完后刷新大纲。 */
  onShellsDone(): void
}

/** 阅读列大约 40 个汉字一行，用来给还没画的块一个滚动高度。 */
export function estimateBlockEm(block: { kind: string; raw: string }): number {
  if (block.kind === 'heading') return 2.6
  const raw = block.raw
  let lines = 1
  let chars = 0
  const cap = Math.min(raw.length, 8_000)
  for (let i = 0; i < cap; i++) {
    if (raw.charCodeAt(i) === 10) lines++
    else chars++
  }
  const wrapped = Math.max(lines, Math.ceil(chars / 40))
  if (block.kind === 'code') return Math.min(wrapped * 1.35 + 0.8, 28)
  return Math.min(wrapped * 1.65 + 0.6, 24)
}

export function createOffscreenShells(host: OffscreenShellHost) {
  /** 用户还在滚动时，解析和挂占位多让一拍。 */
  let scrollIdleAt = 0
  let listening = false
  let mountTimer = 0
  let drainFrame = 0
  const doc = host.contentEl.ownerDocument

  function onScroll(event: Event) {
    if (event.target === host.contentEl) scrollIdleAt = performance.now() + 140
  }

  // 捕获阶段监听，避免同一容器额外绑定滚动处理器。重复挂载复用同一回调。
  function start() {
    cancelMount()
    if (listening) return
    listening = true
    doc.addEventListener('scroll', onScroll, { capture: true, passive: true })
  }

  function cancelMount() {
    window.clearTimeout(mountTimer)
    mountTimer = 0
  }

  let paintObserver: IntersectionObserver | null = null
  const shellQueue: HTMLElement[] = []
  const shelled = new WeakSet<HTMLElement>()
  /** 正文已经高出两屏之后，新块一律先占位。避免每个块都读 scrollHeight。 */
  let preferShell = false

  function deferring(): boolean {
    if (host.blockCount() > DEFER_PAINT_BLOCKS) return true
    return host.hasPending()
  }

  /** 解析时间片的让出间隔：滚动中 140ms，否则 16ms。 */
  function yieldDelay(): number {
    return performance.now() < scrollIdleAt ? 140 : 16
  }

  function reset(): void {
    cancelMount()
    if (listening) doc.removeEventListener('scroll', onScroll, true)
    listening = false
    scrollIdleAt = 0
    cancelAnimationFrame(drainFrame)
    drainFrame = 0
    paintObserver?.disconnect()
    paintObserver = null
    shellQueue.length = 0
    preferShell = false
  }

  function ensureObserver(): IntersectionObserver {
    if (!paintObserver) {
      paintObserver = new IntersectionObserver(
        (entries, observer) => {
          // disconnect 之前已排队的通知仍可能送达。不能用旧元素的 id 去画新文档。
          if (observer !== paintObserver) return
          for (const entry of entries) {
            if (entry.isIntersecting) shellQueue.push(entry.target as HTMLElement)
          }
          if (!drainFrame) drainVisible()
        },
        { root: host.contentEl, rootMargin: '60% 0px 140% 0px' },
      )
    }
    return paintObserver
  }

  function drainVisible(): void {
    const start = performance.now()
    let guard = 0
    while (shellQueue.length > 0 && performance.now() - start < 10 && guard < 36) {
      const el = shellQueue.shift()!
      guard++
      if (!shelled.has(el) || el.parentNode !== host.contentEl) continue
      const id = el.dataset.blockId
      const block = id ? host.findBlock(id) : undefined
      if (!block || host.cache.has(block.id)) {
        paintObserver?.unobserve(el)
        continue
      }
      host.paintBlock(block)
    }
    if (shellQueue.length > 0) {
      drainFrame = requestAnimationFrame(() => {
        drainFrame = 0
        drainVisible()
      })
    }
  }

  /** 这块改画真预览了，卸掉占位标记，避免观察者再画一次。 */
  function release(el: HTMLElement): void {
    if (!shelled.delete(el)) return
    paintObserver?.unobserve(el)
  }

  /** 画之前先问：这一块是不是还停在估高上。测量必须发生在清掉 minHeight 之前。 */
  function has(el: HTMLElement): boolean {
    return shelled.has(el)
  }

  /**
   * 屏外块先占位。已经画对的跳过；切档后表面变了的，卸掉旧预览，滚到再画。
   */
  function queue(el: HTMLElement, block: BlockView): void {
    if (block.kind === 'pending') return
    if (isWhitespaceGap(block)) {
      if (!el.classList.contains('gap')) host.paintBlock(block)
      return
    }
    if (host.cache.isCurrent(block)) return
    if (host.isFocused(block)) {
      host.paintBlock(block)
      return
    }
    host.cache.delete(block.id)
    if (shelled.has(el) && el.dataset.kind === block.kind) {
      ensureObserver().observe(el)
      return
    }
    host.prepareShell(el, block)
    const em = estimateBlockEm(block)
    el.style.containIntrinsicSize = `auto ${em}em`
    el.style.minHeight = `${em}em`
    shelled.add(el)
    ensureObserver().observe(el)
  }

  /**
   * 这一批要不要直接画。
   * 只在批次开始时读一次布局：逐块读 scrollHeight 会让十万块的挂载变成强制布局的平方。
   */
  function drawThisBatch(blockCount: number): boolean {
    if (!deferring()) return true
    if (blockCount === 0) return false
    if (!preferShell) {
      const height = host.contentEl.clientHeight
      if (height > 0 && host.contentEl.scrollHeight > height * 2) preferShell = true
    }
    if (!preferShell) return true
    if (performance.now() < scrollIdleAt) return false
    const height = host.contentEl.clientHeight
    if (height <= 0) return false
    // 人已经滚到尾巴附近才继续画，避免新内容落在视野里却还是空白。
    return host.contentEl.scrollTop + height * 2 >= host.contentEl.scrollHeight - 8
  }

  function allBlocksConnected(desired: HTMLElement[]): boolean {
    if (desired.length === 0) return true
    return desired[desired.length - 1]!.parentNode === host.contentEl
  }

  /** 用 offsetTop 二分，找到滚动位置附近的块。元素都已经挂上时才用。 */
  function indexNearScroll(desired: HTMLElement[], top: number): number {
    let lo = 0
    let hi = desired.length - 1
    let ans = 0
    while (lo <= hi) {
      const mid = (lo + hi) >> 1
      if (desired[mid]!.offsetTop < top) {
        ans = mid
        lo = mid + 1
      } else hi = mid - 1
    }
    return ans
  }

  /** 长文优先画视口附近的块，其余留给占位队列。 */
  function paintViewport(desired: HTMLElement[], alive: () => boolean): void {
    const start = allBlocksConnected(desired) ? indexNearScroll(desired, host.contentEl.scrollTop) : 0
    const limit = host.contentEl.scrollTop + Math.max(host.contentEl.clientHeight, 640) * 3
    let cursor = Math.max(0, start - 2)
    let painted = 0
    for (; cursor < desired.length && painted < 180 && alive(); cursor++) {
      const el = desired[cursor]!
      if (el.parentNode !== host.contentEl) host.contentEl.appendChild(el)
      host.paintBlock(host.blockAt(cursor)!)
      painted++
      if (painted >= 8 && el.offsetTop > limit) break
    }
  }

  /** 首屏之外的块分批挂进 DOM，只占位，不画预览。 */
  function mountRest(desired: HTMLElement[], alive: () => boolean, onDone: () => void): void {
    let cursor = 0
    const step = () => {
      mountTimer = 0
      if (!alive()) return
      // 滚动时别往下挂占位，阅读这一帧优先。
      if (performance.now() < scrollIdleAt) {
        mountTimer = window.setTimeout(step, 80)
        return
      }
      const end = Math.min(cursor + SHELL_BATCH, desired.length)
      const frag = document.createDocumentFragment()
      for (let i = cursor; i < end; i++) {
        const el = desired[i]!
        if (el.parentNode !== host.contentEl) frag.appendChild(el)
      }
      if (frag.hasChildNodes()) host.contentEl.appendChild(frag)
      for (let i = cursor; i < end; i++) {
        const block = host.blockAt(i)
        const el = desired[i]
        if (block && el) queue(el, block)
        if (!alive()) return
      }
      cursor = end
      if (cursor < desired.length) mountTimer = window.setTimeout(step, 16)
      else {
        host.onShellsDone()
        onDone()
      }
    }
    mountTimer = window.setTimeout(step, 16)
  }

  return { start, deferring, yieldDelay, reset, release, has, queue, drawThisBatch, paintViewport, mountRest }
}
