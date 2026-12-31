// 聚焦块的 mermaid 实时预览面板。
//
// 编辑反馈回路原本是「改 → 失焦 → 看图 → 点回来」，对几十行的时序图非常磨人。
// 面板挂在聚焦块内（源码下方），输入防抖 400ms 后重渲；出错就地显示 mermaid
// 的错误信息，上一版图保留不闪。架构红线不碰：CM 仍是裸编辑器只编源码，
// 面板活在块的预览容器里，不用任何 Decoration widget。

import { createMermaidTasks } from './mermaidTasks.ts'
import { renderMermaidSvg } from './mermaid.ts'
import { currentMermaidMode } from './mermaidTheme.ts'
import { createMermaidExportButton } from './mermaidExportMenu.ts'
import { t } from './i18n.ts'

/** 从块 raw（含围栏）里剥出 mermaid 源码。编辑中间态缺收尾围栏也能剥。 */
export function extractMermaidSource(raw: string): string {
  const lines = raw.split('\n')
  if (lines.length > 0 && /^\s*```/.test(lines[0]!)) lines.shift()
  if (lines.length > 0 && /^\s*```\s*$/.test(lines[lines.length - 1]!)) lines.pop()
  return lines.join('\n')
}

export interface MermaidLivePanel {
  el: HTMLElement
  /** CM onChange 转发进来：传整段块 raw（含围栏）。 */
  update(raw: string): void
  refresh(): void
  destroy(): void
}

const DEBOUNCE_MS = 400

export function createMermaidLivePanel(
  initialRaw: string,
  onOpenLightbox: (svg: string) => void,
): MermaidLivePanel {
  const el = document.createElement('div')
  el.className = 'mermaid-live'

  const head = document.createElement('div')
  head.className = 'mermaid-live-head'
  const headLabel = document.createElement('span')
  headLabel.textContent = t('mermaidLiveLabel')
  head.append(headLabel)

  const body = document.createElement('div')
  body.className = 'mermaid-live-body'

  const errorBox = document.createElement('div')
  errorBox.className = 'mermaid-live-error'

  el.append(head, body, errorBox)

  let timer: number | null = null
  const tasks = createMermaidTasks()
  let destroyed = false
  let lastSource = extractMermaidSource(initialRaw)
  let lastGoodSvg: string | null = null
  const exporter = createMermaidExportButton(
    () => lastSource,
    () => Math.round(body.clientWidth) || undefined,
  )
  head.append(exporter.button)

  function showSvg(svg: string): void {
    body.classList.remove('rendering')
    body.replaceChildren()
    const inner = document.createElement('div')
    inner.className = 'mermaid-svg'
    inner.innerHTML = svg
    body.appendChild(inner)
    lastGoodSvg = svg
    el.classList.remove('has-error')
  }

  function showError(message: string): void {
    body.classList.remove('rendering')
    // 上一版图保留：打字途中的语法错误不该把图闪没
    errorBox.textContent = t('mermaidFailedWith', { error: message })
    el.classList.add('has-error')
  }

  function renderNow(source: string): void {
    body.classList.add('rendering')
    void tasks.render(
      body,
      () => renderMermaidSvg(source, currentMermaidMode(), undefined, body.clientWidth, body),
      showSvg,
      showError,
    )
  }

  function update(raw: string): void {
    if (destroyed) return
    const source = extractMermaidSource(raw)
    if (source === lastSource) return
    // 输入防抖期间旧图的结果已经过期。
    tasks.cancel(body)
    exporter.cancel()
    lastSource = source
    if (timer !== null) clearTimeout(timer)
    timer = window.setTimeout(() => {
      timer = null
      renderNow(source)
    }, DEBOUNCE_MS)
  }

  function refresh(): void {
    if (destroyed) return
    if (timer !== null) clearTimeout(timer)
    timer = null
    renderNow(lastSource)
  }

  function destroy(): void {
    destroyed = true
    exporter.destroy()
    if (timer !== null) clearTimeout(timer)
    timer = null
    tasks.cancel(body)
  }

  // 调用方在本轮同步挂载面板。等挂载后再量首帧，否则宽度为零，会误用其他块的栏宽。
  queueMicrotask(() => {
    if (!destroyed && timer === null && !body.classList.contains('rendering')) renderNow(lastSource)
  })

  // 面板在聚焦块里：点它不该冒泡去 content click，否则会按坐标重放光标。
  // 点图本身才放大（已经在改源码，灯箱是「看清这张图」）。
  el.addEventListener('click', (e) => e.stopPropagation())
  body.addEventListener('click', () => {
    if (!destroyed && lastGoodSvg) onOpenLightbox(lastGoodSvg)
  })

  return { el, update, refresh, destroy }
}
