// pdf 域。拆自 platform.ts（见 platform.ts 文件头说明层与域）。
import { detectEnv, tauriApi } from './core.ts'
import { applyUiZoom, currentUiZoom } from './window.ts'

/**
 * 壳里的静默 PDF 导出（PrintToPdf）只接了 WebView2，macOS 没有对等的静默分页 API。
 * 这只决定**走哪条导出路径**：Windows 壳静默出文件，其余（macOS 壳 / 浏览器预览）
 * 退化到系统打印对话框（自带「存为 PDF」）。入口的显隐不再用它——所有平台都有入口。
 */
export function shellSupportsPdfExport(userAgent: string): boolean {
  return !/Mac|iPhone|iPad/i.test(userAgent)
}

/**
 * PDF 存盘对话框。纯原生窗口，不碰页面——调用方先问路径、后做任何视觉变化
 * （翻主题、摊平布局都在用户确认路径之后，0.26.7 教训：翻转在对话框前执行，
 * 用户看到的是「点导出→界面变白」）。浏览器环境返回 null（调用方走 window.print）。
 */
export async function savePdfDialog(defaultName: string): Promise<string | null> {
  if (detectEnv() !== 'shell') return null
  const { save } = await import('@tauri-apps/plugin-dialog')
  const target = await save({
    defaultPath: defaultName,
    filters: [{ name: 'PDF', extensions: ['pdf'] }],
  })
  return target ?? null
}

/** 两条打印路径都在 100% 缩放下等两帧布局完成。期间用户主动改过的缩放优先。 */
async function withPrintLayout(capture: () => void | Promise<void>) {
  const root = document.documentElement
  const zoom = currentUiZoom()
  try {
    await applyUiZoom(1)
    root.classList.add('printing')
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
    await capture()
  } finally {
    root.classList.remove('printing')
    if (currentUiZoom() === 1) await applyUiZoom(zoom)
  }
}

/** Windows 静默导出。遮罩在打印样式下隐藏，整个准备和捕获过程都由它覆盖。 */
export async function exportPdfTo(
  path: string,
  busyTitle?: string,
  prepare?: () => Promise<void>,
  checkCapture?: () => void,
): Promise<'saved'> {
  const { getCurrentWindow, ProgressBarStatus } = await import('@tauri-apps/api/window')
  const win = getCurrentWindow()
  const root = document.documentElement
  const overlay = document.createElement('div')
  overlay.className = 'pdf-exporting'
  document.body.appendChild(overlay)
  try {
    await win.setProgressBar({ status: ProgressBarStatus.Indeterminate }).catch(() => {})
    await prepare?.()
    const { invoke } = await tauriApi()
    await withPrintLayout(async () => {
      checkCapture?.()
      const prevTitle = document.title
      if (busyTitle) document.title = busyTitle
      root.classList.add('pdf-busy')
      try {
        await invoke('print_to_pdf', { path })
      } finally {
        root.classList.remove('pdf-busy')
        // 捕获期间若切换了文档，不能把新窗口标题覆盖回旧值。
        if (busyTitle && document.title === busyTitle) document.title = prevTitle
      }
    })
    return 'saved'
  } finally {
    overlay.remove()
    await win.setProgressBar({ status: ProgressBarStatus.None }).catch(() => {})
  }
}

/** macOS 和浏览器走系统打印对话框。 */
export async function exportPdf(_defaultName: string, checkCapture?: () => void): Promise<'print'> {
  await withPrintLayout(() => {
    checkCapture?.()
    window.print()
  })
  return 'print'
}
