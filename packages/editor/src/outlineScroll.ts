import type { OutlineHeading } from './outlineModel.ts'
import { measureHeadings, type HeadingLocation } from './outlineNavigation.ts'
import { headingOffsetsStale, pickActiveHeadingId, type HeadingOffset } from './outlineSpy.ts'

/** 正文滚动由 readingEvents 合帧。这里只在布局或标题变化时重新量位置。 */
export function createOutlineScroll(
  host: HeadingLocation,
  headings: readonly OutlineHeading[],
  activate: (id: string | null) => void,
) {
  const { contentEl } = host
  let height: number | null = null
  let width = 0
  let viewport = 0
  let offsets: HeadingOffset[] = []
  let pending: MutationObserver | undefined

  const resize = new ResizeObserver(() => {
    if (width !== contentEl.clientWidth || viewport !== contentEl.clientHeight) update()
  })
  resize.observe(contentEl)

  function stopWaiting(): void {
    pending?.disconnect()
    pending = undefined
  }

  function update(): void {
    const { scrollHeight, clientWidth, scrollTop, clientHeight } = contentEl
    viewport = clientHeight
    if (headingOffsetsStale(height, scrollHeight) || width !== clientWidth) {
      height = scrollHeight
      width = clientWidth
      const measured = measureHeadings(host, headings)
      offsets = measured.offsets
      // 公式预热和屏外占位都可能晚于大纲。只在标题不齐时等正文子节点挂载，
      // 即使总高度没变，也不能把半份位置表一直用下去。
      stopWaiting()
      const { lastMissing } = measured
      if (lastMissing !== undefined) {
        // 批量追加时只等最后一个缺失标题，避免每一批都重测整篇。
        pending = new MutationObserver(() => {
          const el = host.getBlockElement(lastMissing)
          if (el && contentEl.contains(el)) refresh()
        })
        pending.observe(contentEl, { childList: true })
      }
    }
    activate(pickActiveHeadingId(offsets, scrollTop, clientHeight, scrollHeight))
  }

  function refresh(): void {
    height = null
    update()
  }

  function dispose(): void {
    stopWaiting()
    resize.disconnect()
  }

  return { update, refresh, dispose }
}
