import { expect, test } from 'bun:test'
import { createSourceDocument } from '@lector/core'
import { shellSupportsPdfExport } from '@lector/shell-web'
import { createDocumentSession, resetSession } from '../src/documentSession.ts'
import { t } from '../src/i18n.ts'
import { createPdfExport, type PdfIO } from '../src/pdfExport.ts'
import type { ViewMode } from '../src/viewMode.ts'

test('shellSupportsPdfExport：非 Apple 壳支持静默 PDF 导出', () => {
  expect(shellSupportsPdfExport('Mozilla/5.0 (Windows NT 10.0; Win64; x64)')).toBe(true)
  expect(shellSupportsPdfExport('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)')).toBe(false)
  expect(shellSupportsPdfExport('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)')).toBe(false)
})

function fixture(text = 'a') {
  const session = createDocumentSession()
  const source = createSourceDocument('C:\\docs\\a.b.markdown', text, 1)
  resetSession(session, source)
  const log: string[] = []
  const controller = new AbortController()
  let mode: ViewMode = 'edit'
  const host = {
    getSession: () => session,
    getViewMode: () => mode,
    defocus() { log.push('defocus'); session.focusedId = null },
  }
  const io: PdfIO = {
    silent: () => true,
    async showDialog() { log.push('confirm'); return 'go' },
    async savePdfDialog(name) { log.push(name); return 'out.pdf' },
    async exportPdf(name, check) { check?.(); log.push('print ' + name); return 'print' },
    async exportPdfTo(path, title, prepare, check) {
      log.push('prepare')
      await prepare?.()
      check?.()
      log.push('write ' + path)
      return 'saved'
    },
    beginPrintTheme() { log.push('light'); return () => log.push('restore') },
    async waitForDiagrams() { log.push('wait') },
    notify: message => log.push(message),
  }
  return {
    session, io, log, controller, setMode(next: ViewMode) { mode = next },
    reopen: () => resetSession(session, source),
    run: createPdfExport(host, controller.signal, io),
  }
}

test('Windows 导出先结束块编辑，选路径后才在遮罩下准备浅色，恢复后通知', async () => {
  const { run, log, session } = fixture()
  session.focusedId = 'b1'
  await run()
  expect(log).toEqual(['defocus', 'a.b.pdf', 'prepare', 'light', 'wait', 'write out.pdf', 'restore', t('pdfSaved')])
})

test('系统打印不弹存盘对话框，也不翻转主题', async () => {
  const { io, run, log } = fixture()
  io.silent = () => false
  await run()
  expect(log).toEqual(['print a.b.pdf'])
})

test('无文档和已卸载窗口不打开打印或路径对话框', async () => {
  const { run, log, session, controller, reopen } = fixture()
  resetSession(session, null)
  await run()
  reopen()
  controller.abort()
  await run()
  expect(log).toEqual([])
})

test('大文档确认期间取消或重开相同路径，不进入下一步', async () => {
  const { run, log, io, reopen } = fixture('x'.repeat(200_001))
  io.showDialog = async () => null
  await run()
  io.showDialog = async () => { reopen(); return 'go' }
  await run()
  expect(log).toEqual([])
})

test('等待保存路径期间忽略重复导出，取消后可重新发起', async () => {
  const { run, log, io } = fixture()
  io.savePdfDialog = async () => { log.push('dialog'); return null }
  await Promise.all([run(), run()])
  expect(log).toEqual(['dialog'])
  await run()
  expect(log).toEqual(['dialog', 'dialog'])
})

for (const change of ['重开', '另存为', '编辑', '切档', '卸载']) {
  test('选择导出路径时' + change + '不会捕获旧任务或改变主题', async () => {
    const { run, log, session, controller, reopen, setMode } = fixture()
    const pending = run()
    switch (change) {
      case '重开': reopen(); break
      case '另存为': session.source = { ...session.source!, path: 'b.md' }; break
      case '编辑': session.revision++; break
      case '切档': setMode('source'); break
      case '卸载': controller.abort(); break
    }
    await pending
    expect(log).toEqual(['a.b.pdf'])
  })
}

test('等待图表时失效仍恢复主题，不打印也不在新文档提示', async () => {
  const { run, log, io, reopen } = fixture()
  io.waitForDiagrams = async () => { reopen() }
  await run()
  expect(log).toEqual(['a.b.pdf', 'prepare', 'light', 'restore'])
})

test('打印异常后恢复主题并释放忙状态，浅色重试不等待图表', async () => {
  const { run, log, io } = fixture()
  io.waitForDiagrams = async () => { throw new Error('timeout') }
  await run()
  expect(log.slice(0, 4)).toEqual(['a.b.pdf', 'prepare', 'light', 'restore'])
  expect(log[4]).toContain(t('pdfFailed'))
  log.length = 0
  io.beginPrintTheme = () => undefined
  await run()
  expect(log).toEqual(['a.b.pdf', 'prepare', 'write out.pdf', t('pdfSaved')])
})
