const METRICS = ['font-size', 'font-family', 'letter-spacing', 'line-height'] as const

/** 读取时复制具体值。getComputedStyle 返回的对象会随页面变化，不能直接带进队列。 */
export function measureMermaid(columnWidth?: number, container?: HTMLElement) {
  const prose = container?.closest('.reading-prose, .mermaid-live') ?? document.querySelector('.reading-prose')
  const width = columnWidth && Number.isFinite(columnWidth) && columnWidth > 0
    ? columnWidth
    : prose?.clientWidth || 800
  // 字号或字距与阅读区不一致时，实际换行数会超过 foreignObject 测得的高度，末行被裁掉。
  const style = prose && getComputedStyle(prose)
  const metrics = METRICS.map(prop => style?.getPropertyValue(prop) ?? '')
  return { width, metrics }
}

/** 甘特图等按父容器宽度布局。隐藏但保留布局，类名让测量避开全局 reduced-motion 规则。 */
export async function withMermaidHost(
  { width, metrics }: ReturnType<typeof measureMermaid>,
  draw: (host: HTMLElement) => Promise<string>,
): Promise<string> {
  const host = document.createElement('div')
  host.className = 'mermaid-render-host'
  host.style.cssText = `position:absolute;visibility:hidden;left:-99999px;top:0;width:${width}px`
  METRICS.forEach((prop, i) => {
    const value = metrics[i]
    if (value) host.style.setProperty(prop, value)
  })
  document.body.appendChild(host)
  try {
    return await draw(host)
  } finally {
    host.remove()
  }
}
