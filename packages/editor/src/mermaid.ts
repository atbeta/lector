import { measureMermaid, withMermaidHost } from './mermaidMeasurement.ts'
import { createMermaidQueue } from './mermaidQueue.ts'
import { createMermaidRuntime, nextMermaidId } from './mermaidRuntime.ts'
import { createMermaidSvgCache } from './mermaidSvgCache.ts'
import { captureMermaidTheme, type MermaidMode } from './mermaidTheme.ts'

export { mergeMermaidConfig, nextUserConfig, parseMermaidConfig } from './mermaidConfig.ts'
export { nextMermaidId } from './mermaidRuntime.ts'
export { forceTextLabels, mermaidExportFontStack, mermaidRenderSignature } from './mermaidTheme.ts'

// 同一个窗口的阅读图、实时预览和图片导出共享库实例及其配置，必须经过同一条队列。
const prepare = createMermaidRuntime()
const enqueue = createMermaidQueue()
const cache = createMermaidSvgCache()

async function render(
  code: string,
  theme: MermaidMode,
  mode: 'preview' | 'export',
  id: string,
  columnWidth?: number,
  container?: HTMLElement,
): Promise<string> {
  const settings = captureMermaidTheme(theme, mode)
  const measurement = measureMermaid(columnWidth, container)
  const source = code.trim()
  // 初始化只看配置，SVG 还取决于画布宽度和文字度量。导出不读写预览缓存。
  const key = settings.key === null ? null : JSON.stringify([settings.key, measurement, source])
  if (key !== null) {
    const hit = cache.get(key)
    if (hit !== undefined) return hit
  }

  return enqueue(key, async () => {
    const api = await prepare(settings)
    const svg = await withMermaidHost(measurement, async host => (await api.render(id, source, host)).svg)
    if (key !== null) cache.put(key, svg)
    return svg
  })
}

export function renderMermaidSvg(
  code: string,
  theme: MermaidMode,
  id = nextMermaidId(),
  columnWidth?: number,
  container?: HTMLElement,
): Promise<string> {
  return render(code, theme, 'preview', id, columnWidth, container)
}

export function renderMermaidExportSvg(
  code: string,
  theme: MermaidMode,
  columnWidth?: number,
  container?: HTMLElement,
): Promise<string> {
  return render(code, theme, 'export', nextMermaidId(), columnWidth, container)
}

export function _resetCacheForTests(): void {
  cache.clear()
}
