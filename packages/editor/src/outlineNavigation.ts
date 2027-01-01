import type { OutlineHeading } from './outlineModel.ts'
import type { HeadingOffset } from './outlineSpy.ts'

export interface HeadingLocation {
  contentEl: HTMLElement
  getBlockElement(id: string): HTMLElement | undefined
}

/** 标题跳转固定顶部对齐，呼吸区由正文的 scroll-padding-top 提供。 */
export function jumpToHeading(host: HeadingLocation, id: string): boolean {
  const el = host.getBlockElement(id)
  if (!el) return false
  el.scrollIntoView({ behavior: 'auto', block: 'start' })
  return true
}

/** 按正文顺序量取滚动坐标。分批挂载时，脱离正文的占位块还没有有效位置。 */
export function measureHeadings(host: HeadingLocation, headings: readonly OutlineHeading[]) {
  const { contentEl } = host
  const origin = contentEl.getBoundingClientRect().top - contentEl.scrollTop
  const offsets: HeadingOffset[] = []
  let lastMissing: string | undefined
  for (const { id } of headings) {
    const el = host.getBlockElement(id)
    if (el && contentEl.contains(el)) offsets.push({ id, top: el.getBoundingClientRect().top - origin })
    else lastMissing = id
  }
  return { offsets, lastMissing }
}
