/** 比栏宽多出这点才算超宽。1px 吃掉亚像素。 */
const COLUMN_SLACK_PX = 1

/**
 * 表是否要比阅读栏更宽，从而在栏内横滑。
 *
 * 外框停在设置的最大行宽里，不借两侧留白。栏宽还没量到（0）时不滑，
 * 避免首帧把一张还没排完的表误判成超宽。
 */
export function tableScrollsInColumn(tableScrollWidth: number, columnWidth: number): boolean {
  if (!(tableScrollWidth > 0) || !(columnWidth > 0)) return false
  return tableScrollWidth > columnWidth + COLUMN_SLACK_PX
}

/**
 * 表比阅读栏宽，就在栏内横滑。
 * 外框不超过设置的最大行宽，不借两侧留白——借出去会占满整行，末列还会被裁掉。
 */
export function markWideTables(el: HTMLElement): void {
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
export function measureNearTables(contentEl: HTMLElement): void {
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
