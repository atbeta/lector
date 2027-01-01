import { mountTitlebarInset } from './titlebarInset.ts'
import { createBindingGroup } from './interactionLifecycle.ts'
import type { createOutline } from './outline.ts'
import type { createReadingPositionController } from './readingPositionController.ts'
import type { Sidebar } from './sidebar.ts'

const startBinding = createBindingGroup()

/** 正文、整篇 CM 共用一份捕获监听。切换承载时以当前滚动层为准。 */
export function bindReadingEvents({
  contentEl, sidebar, outline, positions, renderStatus, getScroller,
}: {
  contentEl: HTMLElement
  sidebar: Pick<Sidebar, 'sync'>
  outline: Pick<ReturnType<typeof createOutline>, 'updateActiveHeading' | 'syncVisibility'>
  positions: Pick<ReturnType<typeof createReadingPositionController>, 'scheduleRecordPosition'>
  renderStatus(): void
  getScroller?: () => HTMLElement | null
}): () => void {
  const lifetime = startBinding(contentEl)
  const { signal } = lifetime
  const classes = document.documentElement.classList
  const scroller = () => getScroller?.() ?? contentEl
  let headingFrame: number | undefined
  let resizeFrame: number | undefined
  let idle: number | undefined
  let pendingScroller: HTMLElement | undefined

  function stopScrolling() {
    classes.remove('is-scrolling')
    idle = undefined
  }

  document.addEventListener('scroll', event => {
    const current = scroller()
    if (event.target !== current) return
    classes.add('is-scrolling')
    window.clearTimeout(idle)
    idle = window.setTimeout(stopScrolling, 600)
    if (headingFrame !== undefined && pendingScroller === current) return
    pendingScroller = current
    positions.scheduleRecordPosition()
    if (headingFrame !== undefined) return
    headingFrame = requestAnimationFrame(() => {
      headingFrame = undefined
      // 只在这一帧持有滚动层，避免关闭大文件后仍引用已卸载的 CM。
      const target = pendingScroller
      pendingScroller = undefined
      if (scroller() === target) outline.updateActiveHeading()
    })
  }, { passive: true, capture: true, signal })

  lifetime.own(mountTitlebarInset())
  window.addEventListener('resize', () => {
    if (resizeFrame !== undefined) return
    resizeFrame = requestAnimationFrame(() => {
      resizeFrame = undefined
      const docked = classes.contains('sidebar-docked')
      sidebar.sync()
      if (docked !== classes.contains('sidebar-docked')) {
        outline.syncVisibility()
        renderStatus()
      }
    })
  }, { passive: true, signal })

  lifetime.own(() => {
    pendingScroller = undefined
    if (headingFrame !== undefined) cancelAnimationFrame(headingFrame)
    if (resizeFrame !== undefined) cancelAnimationFrame(resizeFrame)
    if (idle !== undefined) {
      window.clearTimeout(idle)
      stopScrolling()
    }
  })
  return lifetime.dispose
}
