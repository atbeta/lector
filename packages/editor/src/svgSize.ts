/** 只看根 SVG 的设计尺寸，避免把子图形或百分比当成整张图的宽高。 */
export function readSvgSize(svg: string): { width: number; height: number } | null {
  const head = /<svg\b[^>]*>/i.exec(svg)?.[0]
  if (!head) return null
  const box = /\sviewBox\s*=\s*["']([^"']+)["']/i.exec(head)?.[1]
  if (box) {
    const parts = box.trim().split(/[\s,]+/).map(Number)
    if (parts.length === 4 && parts.every(Number.isFinite) && parts[2]! > 0 && parts[3]! > 0) {
      return { width: parts[2]!, height: parts[3]! }
    }
  }
  const width = Number(/\swidth\s*=\s*["']([\d.]+)(?:px)?["']/i.exec(head)?.[1])
  const height = Number(/\sheight\s*=\s*["']([\d.]+)(?:px)?["']/i.exec(head)?.[1])
  return Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0 ? { width, height } : null
}
