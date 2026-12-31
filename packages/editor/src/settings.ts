import {
  DEFAULT_SETTINGS,
  normalizeSettings,
  typographyHome,
  withReadingTheme,
  type EditorSettings,
  type ReadingThemeId,
  type ThemeMode,
} from '@lector/core'
import { applyUiZoom, loadSettings, saveSettings } from '@lector/shell-web'

let current: EditorSettings = DEFAULT_SETTINGS
const listeners = new Set<(s: EditorSettings) => void>()
const mq = typeof window !== 'undefined' ? window.matchMedia('(prefers-color-scheme: dark)') : null
let printingLight = false

function applyTheme(theme: ThemeMode) {
  const resolved = printingLight ? 'light' : theme === 'system' ? (mq?.matches ? 'dark' : 'light') : theme
  document.documentElement.setAttribute('data-theme', resolved)
  document.documentElement.setAttribute('data-theme-mode', theme)
}

/** 只改变打印纸面，让图表订阅收到实际颜色变化。用户偏好和持久化数据不参与临时切换。 */
export function beginPrintTheme(): (() => void) | undefined {
  if (document.documentElement.dataset.theme !== 'dark') return
  function update(light: boolean) {
    printingLight = light
    applyTheme(current.theme)
    listeners.forEach(fn => fn(current))
  }
  try {
    update(true)
  } catch (error) {
    update(false)
    throw error
  }
  return () => update(false)
}

/**
 * 自定义样式的容器：永远建在 <head> 末尾。
 *
 * 放末尾而不是中间，是为了让「用户想覆盖哪条规则都能覆盖」——同权重下后者胜出，
 * 就不用为了一行改色去写 !important 军备竞赛。Typora / Obsidian / VS Code
 * 开放自定义 CSS 也都是这个做法。
 */
let customStyleEl: HTMLStyleElement | null = null

function applyCustomCss(css: string): void {
  if (!customStyleEl) {
    customStyleEl = document.createElement('style')
    customStyleEl.id = 'lector-custom-css'
    document.head.appendChild(customStyleEl)
  }
  if (customStyleEl.textContent !== css) customStyleEl.textContent = css
}

function applyVars(s: EditorSettings) {
  const root = document.documentElement
  root.style.setProperty('--reading-font-size', `${s.fontSize}px`)
  root.style.setProperty('--reading-line-height', `${s.lineHeight}`)
  root.style.setProperty('--reading-max-w', `${s.readingWidth}px`)
  // 界面缩放：整页等比。壳里走 WebView 原生 zoom（见 shell-web/window.ts applyUiZoom）
  // ——它改布局视口，100vh 骨架跟着窗口走。**不要**在这里打 CSS zoom 到 <html>：
  // 那只缩放绘制、不改视口，放大时状态行被顶出窗口、缩小时底部留空带。
  void applyUiZoom(s.uiZoom / 100)
  for (const fn of zoomListeners) fn()
  root.classList.toggle('font-serif', s.fontFamily === 'serif')
  // 阅读主题：纸墨与排版性格全在 CSS 里按这个属性生效（reading-themes.css）。
  // data-theme 与它是正交的两轴——theme 管明暗，readingTheme 管「读起来像什么」。
  root.setAttribute('data-reading-theme', s.readingTheme)
  // 代码行号：阅读态 gutter 的显隐走这个类（编辑态 CM 由 documentEditor 读设置）
  root.classList.toggle('code-ln-off', !s.codeLineNumbers)
  // 软换行：mdastHtml 把段内 `\n` 原样留在 HTML 里，显示与否交给 CSS
  // （reader.css 的 pre-line 规则）。阅读与导出分开挂类，打印时 html.printing
  // 会让屏幕那条规则退场，两条互不干扰。
  root.classList.toggle('soft-breaks-reading', s.preserveSoftBreaksReading)
  root.classList.toggle('soft-breaks-export', s.preserveSoftBreaksExport)
  applyCustomCss(s.customCss ?? '')
}

export function notify(handler: (s: EditorSettings) => void): () => void {
  listeners.add(handler)
  return () => listeners.delete(handler)
}

export function getSettings(): EditorSettings {
  return { ...current }
}

export function setSettings(next: EditorSettings, persist = true) {
  current = normalizeSettings(next)
  applyTheme(current.theme)
  applyVars(current)
  listeners.forEach((fn) => fn(current))
  if (persist) {
    void saveSettings(current)
  }
}

export function resetSettings() {
  setSettings(DEFAULT_SETTINGS, true)
}

/**
 * 选一款阅读主题：套用它的标定排版 + 切纸墨。
 *
 * 用户之后动字号/行距/栏宽仍然有效——那些改动只改设置值，不动 readingTheme，
 * 所以画廊里那张卡依然亮着（设置面板会给它标一句「已微调」）。
 */
export function setReadingTheme(id: ReadingThemeId) {
  setSettings(withReadingTheme(current, id))
}

/** 在当前明暗下切换明暗（顶栏浮层与菜单共用）。 */
export function setThemeMode(mode: ThemeMode) {
  setSettings({ ...current, theme: mode })
}

/**
 * 字号步进：菜单里的「增大/减小字号」。
 * 复用设置里的 fontSize（clamp 11–32 已在 core 里做），不另开一套缩放比例——
 * 两套缩放会互相打架，用户也会分不清哪个在生效。
 */
export function stepFontSize(delta: number) {
  setSettings({ ...current, fontSize: current.fontSize + delta })
}

export function resetFontSize() {
  // 回到当前阅读主题的标定字号，不是写死 17。手册主题的家是 16。
  setSettings({ ...current, fontSize: typographyHome(current).fontSize })
}

/**
 * 界面缩放的档位。快捷键与滑杆共用。
 * 125 / 150 是演示常用档；两档间距不等，滑杆按档等分，不按百分比线性铺。
 */
export const UI_ZOOM_STEPS = [70, 80, 90, 100, 110, 125, 150] as const

/**
 * 从当前值走向相邻的一档。
 * 当前值落在两档之间（旧滑杆写过 120 这类值）时，加号去更高的下一档，减号去更低的上一档，不跳档。
 */
export function uiZoomStep(current: number, delta: number): number {
  if (delta > 0) {
    const i = UI_ZOOM_STEPS.findIndex((v) => v > current)
    return i < 0 ? UI_ZOOM_STEPS[UI_ZOOM_STEPS.length - 1]! : UI_ZOOM_STEPS[i]!
  }
  if (delta < 0) {
    for (let i = UI_ZOOM_STEPS.length - 1; i >= 0; i--) {
      if (UI_ZOOM_STEPS[i]! < current) return UI_ZOOM_STEPS[i]!
    }
    return UI_ZOOM_STEPS[0]
  }
  return current
}

/** 步进一档界面缩放（方向键/快捷键用）。 */
export function stepUiZoom(delta: number) {
  setSettings({ ...getSettings(), uiZoom: uiZoomStep(getSettings().uiZoom, delta) })
}

/** 界面缩放变化后的回调（状态行读数要跟着变）。
 *  挂在这里是因为 applyVars 是所有缩放入口的唯一咽喉：快捷键、菜单、
 *  设置里的滑块都最终走到它——挂在任一入口上都会漏掉别的入口。 */
const zoomListeners = new Set<() => void>()

export function onUiZoomApplied(fn: () => void): () => void {
  zoomListeners.add(fn)
  return () => zoomListeners.delete(fn)
}

/** 界面缩放回到 100%。 */
export function resetUiZoom() {
  setSettings({ ...getSettings(), uiZoom: DEFAULT_SETTINGS.uiZoom })
}

export async function initSettings(signal: AbortSignal) {
  const raw = await loadSettings().catch(() => null)
  if (signal.aborted) return
  current = normalizeSettings(raw)
  applyTheme(current.theme)
  applyVars(current)
  mq?.addEventListener('change', () => {
    if (current.theme === 'system') {
      applyTheme('system')
      // SVG 的颜色来自实际纸面。系统切换明暗时偏好值仍为 system，也要通知。
      listeners.forEach((fn) => fn(current))
    }
  }, { signal })
  listeners.forEach((fn) => fn(current))
}
