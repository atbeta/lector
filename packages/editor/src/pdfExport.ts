import { formatCount } from '@lector/core'
import { detectEnv, exportPdf, exportPdfTo, savePdfDialog, shellSupportsPdfExport } from '@lector/shell-web'
import { showDialog } from './dialog.ts'
import type { DocumentEditor } from './documentEditor.ts'
import { documentVersion, sameVersion } from './documentSession.ts'
import { showToast } from './feedback.ts'
import { t } from './i18n.ts'
import { docStem } from './paths.ts'
import { beginPrintTheme } from './settings.ts'

type PdfHost = Pick<DocumentEditor, 'getSession' | 'getViewMode' | 'defocus'>

const defaultIO = {
  silent: () => detectEnv() === 'shell' && shellSupportsPdfExport(navigator.userAgent),
  showDialog, savePdfDialog, exportPdf, exportPdfTo, beginPrintTheme, notify: showToast,
  // 图表设置防抖 250ms，给 SVG 重绘留出时间。
  waitForDiagrams: () => new Promise<void>(resolve => setTimeout(resolve, 900)),
}
export type PdfIO = typeof defaultIO

/** 同一窗口只允许一个导出任务。路径确认、主题准备和打印布局都可能跨过一次重开。 */
export function createPdfExport(host: PdfHost, signal: AbortSignal, io: PdfIO = defaultIO) {
  let busy = false
  return async function runExportPdf(): Promise<void> {
    const session = host.getSession()
    if (busy || signal.aborted || !session.source) return
    const version = documentVersion(session)
    const { path } = session.source
    const length = session.source.text.length
    const mode = host.getViewMode()
    const current = () => {
      const now = host.getSession()
      return !signal.aborted && sameVersion(version, now) && path === now.source?.path && mode === host.getViewMode()
    }
    // 由壳在最后一帧、实际调用打印之前同步执行，抛出后仍会走布局清理。
    const cancelled = new Error('PDF export cancelled')
    function checkCapture() {
      if (!current() || host.getSession().focusedId !== null) throw cancelled
    }

    busy = true
    try {
      if (session.focusedId !== null) host.defocus()
      checkCapture()
      const name = docStem(path) + '.pdf'
      if (length > 200_000) {
        const go = await io.showDialog({
          title: t('pdfLargeTitle'),
          body: t('pdfLargeBody', { size: formatCount(length) }),
          actions: [
            { id: 'cancel', label: t('cancelAction') },
            { id: 'go', label: t('pdfLargeContinue') },
          ],
        })
        if (go !== 'go') return
        checkCapture()
      }
      if (!io.silent()) {
        await io.exportPdf(name, checkCapture)
        return
      }
      const target = await io.savePdfDialog(name)
      if (!target) return
      checkCapture()
      let restore: (() => void) | undefined
      try {
        await io.exportPdfTo(target, t('pdfExporting'), async () => {
          checkCapture()
          restore = io.beginPrintTheme()
          if (restore) await io.waitForDiagrams()
          checkCapture()
        }, checkCapture)
      } finally {
        restore?.()
      }
      if (current()) io.notify(t('pdfSaved'))
    } catch (error) {
      if (error !== cancelled && current()) io.notify(t('pdfFailed') + ' ' + String(error))
    } finally {
      busy = false
    }
  }
}
