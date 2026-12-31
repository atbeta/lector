import { t } from './i18n.ts'
import { showSvgInLightbox } from './lightbox.ts'
import { renderMermaidSvg } from './mermaid.ts'
import { currentMermaidMode } from './mermaidTheme.ts'
import { createMermaidExportButton } from './mermaidExportMenu.ts'
import type { MermaidTasks } from './mermaidTasks.ts'
import { observeMermaidWidth } from './mermaidWidth.ts'
import type { ViewMode } from './viewMode.ts'

/** 阅读态图表。切档保留已成功绘制的 SVG，永久移除时连同交互一起释放。 */
export function createMermaidPreview(
  source: string,
  getViewMode: () => ViewMode,
  tasks: MermaidTasks,
) {
  const diagram = document.createElement('div')
  diagram.className = 'mermaid-diagram'
  const status = document.createElement('div')
  status.className = 'mermaid-status'
  status.textContent = t('mermaidLoading')
  diagram.appendChild(status)

  function show(svg: string) {
    const inner = document.createElement('div')
    inner.className = 'mermaid-svg'
    inner.innerHTML = svg
    diagram.replaceChildren(inner)
  }

  function fail(error: string) {
    const message = document.createElement('div')
    message.className = 'mermaid-error'
    message.textContent = t('mermaidFailedWith', { error })
    const fallback = document.createElement('pre')
    fallback.className = 'mermaid-source'
    const code = document.createElement('code')
    code.textContent = source
    fallback.appendChild(code)
    diagram.replaceChildren(message, fallback)
  }

  const resize = observeMermaidWidth(diagram, width => {
    const theme = currentMermaidMode()
    void tasks.render(diagram, () => renderMermaidSvg(source, theme, undefined, width, diagram), show, fail)
  })
  const exporter = createMermaidExportButton(() => source, resize.width)

  function open(event: MouseEvent) {
    // 编辑档交给上层聚焦块，只有阅读档点图才放大。
    if (!diagram.isConnected || getViewMode() !== 'read') return
    event.stopPropagation()
    const svg = diagram.querySelector('svg')
    if (svg) showSvgInLightbox(new XMLSerializer().serializeToString(svg), 'mermaid')
  }

  diagram.addEventListener('click', open)
  return {
    diagram,
    exportButton: exporter.button,
    resume: resize.start,
    pause() {
      resize.stop(tasks.cancel(diagram))
      exporter.cancel()
    },
    destroy() {
      resize.stop(tasks.cancel(diagram))
      exporter.destroy()
      diagram.removeEventListener('click', open)
    },
  }
}
