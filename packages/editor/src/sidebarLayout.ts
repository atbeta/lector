import { t } from './i18n.ts'
import { SIDEBAR_MAX, SIDEBAR_MIN } from './sidebarPreferences.ts'

/** 设置加载前样式表以 rem 声明列宽，加载后设置写入 px。 */
export function readingWidthPx(value: string, rootFontSize: number): number {
  const match = /^([\d.]+)(px|rem)$/i.exec(value.trim())
  const width = Number(match?.[1]) * (match?.[2]?.toLowerCase() === 'rem' ? rootFontSize : 1)
  return Number.isFinite(width) && width > 0 ? width : 800
}

/** 没选过开合偏好时才用窗口宽度决定初始状态。默认 1200px 可容纳 288px 侧栏和 800px 正文。 */
export function sidebarFits(viewport: number, width: number, reading: number): boolean {
  return viewport >= width + reading + 112
}

export function defaultSidebarOpen(root: HTMLElement, width: number): boolean {
  const style = getComputedStyle(root)
  const reading = readingWidthPx(style.getPropertyValue('--reading-max-w'), Number.parseFloat(style.fontSize))
  return sidebarFits(window.innerWidth, width, reading)
}

/** 侧栏始终停靠在正文左边，收窄窗口时只调整网格轨道，不遮挡正文。 */
export function createSidebarLayout(root: HTMLElement) {
  const el = document.createElement('aside')
  el.className = 'sidebar'
  el.id = 'sidebar'
  const body = document.createElement('div')
  body.className = 'sidebar-body'
  const grip = document.createElement('div')
  grip.className = 'sidebar-grip'
  grip.setAttribute('role', 'separator')
  grip.setAttribute('aria-orientation', 'vertical')
  grip.setAttribute('aria-valuemin', String(SIDEBAR_MIN))
  grip.setAttribute('aria-valuemax', String(SIDEBAR_MAX))
  grip.tabIndex = 0
  el.append(body, grip)

  function relabel(): void {
    el.setAttribute('aria-label', t('outlineTitle'))
    const tip = t('sidebarResizeTip')
    grip.setAttribute('aria-label', tip)
    grip.dataset.tip = tip
  }

  function setWidth(width: number): void {
    root.style.setProperty('--sidebar-w', `${width}px`)
    grip.setAttribute('aria-valuenow', String(width))
  }

  function setDocked(open: boolean): void {
    root.classList.toggle('sidebar-docked', open)
    // 退场动画结束前仍需绘制，但已不可点击或聚焦。
    el.inert = !open
    el.setAttribute('aria-hidden', String(!open))
  }

  relabel()
  return { el, body, grip, relabel, setWidth, setDocked }
}
