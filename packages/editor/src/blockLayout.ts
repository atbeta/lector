import { whenCodePreviewIdle } from './codePreview.ts'
import { measureNearTables } from './wideTable.ts'
import type { ViewMode } from './viewMode.ts'

/** 仅在块视图挂载时观察栏宽和样式。切档和换文档时取消测量与延迟布局。 */
export function createBlockLayout(contentEl: HTMLElement) {
  let active = false
  let mode: ViewMode | undefined
  let stale = true
  let generation = 0
  let measureFrame = 0
  let containFrame = 0

  function scheduleMeasure() {
    if (!active || measureFrame) return
    measureFrame = requestAnimationFrame(() => {
      measureFrame = 0
      measureNearTables(contentEl)
    })
  }

  const tables = new ResizeObserver(scheduleMeasure)
  const column = new MutationObserver(scheduleMeasure)

  function mount() {
    if (active) return
    active = true
    tables.observe(contentEl)
    column.observe(contentEl.ownerDocument.documentElement, {
      attributes: true,
      attributeFilter: ['style', 'class', 'data-reading-theme'],
    })
  }

  // 反复切换 content-visibility 会让块边距和估高跳动。仅结构、档位或偏好变化才重新测量。
  function settle(next: ViewMode) {
    mount()
    if (!stale && mode === next && contentEl.classList.contains('blocks-cv')) return
    mode = next
    stale = false
    contentEl.classList.remove('blocks-cv')
    const ticket = ++generation
    cancelAnimationFrame(containFrame)
    // 首屏图表完成后留出两帧布局，确保大纲得到真实高度。
    void whenCodePreviewIdle().then(() => {
      if (ticket !== generation) return
      containFrame = requestAnimationFrame(() => {
        containFrame = requestAnimationFrame(() => {
          containFrame = 0
          if (ticket === generation) contentEl.classList.add('blocks-cv')
        })
      })
    })
  }

  function detach() {
    active = false
    stale = true
    generation++
    tables.disconnect()
    column.disconnect()
    cancelAnimationFrame(measureFrame)
    cancelAnimationFrame(containFrame)
    measureFrame = containFrame = 0
    contentEl.classList.remove('blocks-cv')
  }

  return { settle, detach, invalidate: () => { stale = true } }
}
