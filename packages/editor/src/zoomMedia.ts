import { readSvgSize } from './svgSize.ts'
import type { ZoomSize } from './zoomMath.ts'

/** 位图交给浏览器解码，只有 SVG 才需要从源码取得设计尺寸。 */
export function svgNaturalSizeFromSource(src: string): ZoomSize | null {
  let markup = src
  if (/^data:/i.test(src)) {
    const comma = src.indexOf(',')
    if (comma < 0) return null
    const meta = src.slice(0, comma)
    if (!/^data:image\/svg\+xml(?:;|$)/i.test(meta)) return null
    try {
      const body = decodeURIComponent(src.slice(comma + 1))
      markup = /;base64$/i.test(meta) ? atob(body) : body
    } catch {
      return null
    }
  }
  const size = readSvgSize(markup)
  return size && { w: size.width, h: size.height }
}

export function mountZoomImage(
  media: HTMLElement, src: string, alt: string, signal: AbortSignal, onSize: (size: ZoomSize) => void,
): void {
  // 每次显示独占一个 img。换图时撤销监听并终止旧请求，迟到的 load 不能写回新图。
  const img = document.createElement('img')
  img.className = 'lb-img'
  img.alt = alt
  img.draggable = false
  media.replaceChildren(img)
  signal.addEventListener('abort', () => img.removeAttribute('src'), { once: true })
  const size = svgNaturalSizeFromSource(src)
  if (!size) {
    img.addEventListener('load', () => {
      if (img.naturalWidth > 0 && img.naturalHeight > 0) {
        onSize({ w: img.naturalWidth, h: img.naturalHeight })
      }
    }, { once: true, signal })
  }
  img.src = src
  if (size) onSize(size)
}

/** 仅挂载由 Mermaid 渲染的内联图。先读原始尺寸，再解除正文预览的宽高限制。 */
export function mountZoomSvg(media: HTMLElement, markup: string, label: string): ZoomSize | null {
  const template = document.createElement('template')
  template.innerHTML = markup
  const svg = template.content.querySelector('svg')
  if (!svg) return null
  const size = svgNaturalSizeFromSource(markup)
  if (size && !svg.hasAttribute('viewBox')) svg.setAttribute('viewBox', `0 0 ${size.w} ${size.h}`)
  svg.setAttribute('aria-label', label)
  media.replaceChildren(svg)
  const rect = size ? null : svg.getBoundingClientRect()
  for (const axis of ['width', 'height']) {
    svg.setAttribute(axis, '100%')
    svg.style.setProperty(axis, '100%', 'important')
    svg.style.setProperty('max-' + axis, 'none', 'important')
  }
  svg.style.display = 'block'
  if (size) return size
  return rect && rect.width > 0 && rect.height > 0 ? { w: rect.width, h: rect.height } : null
}
