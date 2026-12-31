// 语言切换走真实入口。状态行和打印测试独立挂载外框，精确控制重开与异步返回顺序。
import assert from 'node:assert/strict'
import { exitSkipped, launchBrowser } from './browser.mjs'

const browser = await launchBrowser()
if (!browser) exitSkipped('编辑器外框', process.argv.includes('--strict'))
const url = process.argv[2] ?? 'http://localhost:5199/'

async function fixture() {
  const { createEditorChrome } = await import('/src/editorChrome.ts')
  const { createDocumentSession, resetSession } = await import('/src/documentSession.ts')
  const session = createDocumentSession()
  const open = (path = '/test/a.md') => {
    resetSession(session, { path, text: 'x' })
    session.blocks = [{ id: 'one', kind: 'paragraph', raw: 'x' }]
  }
  open()
  const actions = []
  const deps = {
    contentEl: document.getElementById('content'), getSession: () => session,
    isLarge: () => false, getLargeInfo: () => ({ bytes: 0, totalLines: 0, words: null }),
    defocus() {}, getViewMode: () => 'edit', setViewMode: mode => actions.push(mode),
    sourcePlainText: () => null,
  }
  const chrome = createEditorChrome(deps)
  chrome.init()
  chrome.setDocumentTitle(session.source.path)
  window.__chrome = { chrome, session, open, actions }
}

async function verify(name, test, expected, real = false) {
  const page = await browser.newPage({ locale: 'zh-CN', userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' })
  const errors = []
  page.on('pageerror', e => errors.push(String(e)))
  try {
    if (!real) await page.route('**/src/main.ts*', route => route.fulfill({ contentType: 'text/javascript', body: '' }))
    await page.goto(url + '?doc=empty')
    if (real) await page.waitForSelector('.empty-new', { timeout: 3000 })
    else await page.evaluate(fixture)
    assert.deepEqual(await page.evaluate(test), expected)
    assert.deepEqual(errors, [])
    console.log('PASS', name)
  } catch (error) {
    process.exitCode = 1
    console.error('FAIL', name, error.message)
  } finally {
    await page.close()
  }
}

await verify('档位重标保留按钮、焦点和选择，重复初始化只分派一次，释放后不再响应', async () => {
  const { chrome, actions, session } = window.__chrome
  const { applyLanguage, t } = await import('/src/i18n.ts')
  chrome.init()
  session.dirty = true
  const edit = document.querySelector('.mode-opt[data-mode="edit"]')
  edit.focus()
  applyLanguage('en')
  chrome.relabel()
  const retained = [document.activeElement === edit, edit.ariaLabel, edit.ariaChecked, edit.tabIndex]
  const { saveBtn } = chrome.elements
  const read = document.querySelector('.mode-opt[data-mode="read"]')
  read.click()
  chrome.dispose()
  read.click()
  return [retained, saveBtn.disabled, saveBtn.dataset.tip === t('saveAria'), actions]
}, [[true, 'Edit', 'true', 0], false, true, ['read']])

await verify('切换语言只翻译加载提示，不把加载中的文件替换成最近列表', async () => {
  const { getSettings, setSettings } = await import('/src/settings.ts')
  const root = document.documentElement
  root.classList.remove('is-empty')
  root.classList.add('is-loading')
  const content = document.getElementById('content')
  content.innerHTML = '<div class="loading-state"><span class="loading-spinner"></span></div>'
  const spinner = content.querySelector('.loading-spinner')
  setSettings({ ...getSettings(), language: 'en' })
  return [root.lang, spinner.isConnected, spinner.ariaLabel, !!content.querySelector('.empty-new')]
}, ['en', true, 'Loading…', false], true)

await verify('状态按钮不能跨会话保存，取消订阅与释放后旧回调和定时刷新都失效', async () => {
  const { chrome, actions, session, open } = window.__chrome
  const right = document.getElementById('status-right')
  session.dirty = true
  const off = chrome.setStatusActions({ onSaveNow: () => actions.push('save') })
  const save = right.querySelector('button')
  save.click()
  open()
  session.dirty = true
  save.click()
  chrome.renderStatus()
  const next = right.querySelector('button')
  off()
  next.click()
  chrome.scheduleRenderStatus()
  chrome.dispose()
  right.textContent = 'disposed'
  await new Promise(resolve => setTimeout(resolve, 200))
  return [actions, right.textContent]
}, [['save'], 'disposed'])

await verify('连续输入合并一次刷新，立即重标取消旧计时器，关闭文档清空两侧读数', async () => {
  const { chrome, session } = window.__chrome
  const left = document.getElementById('status-left')
  const right = document.getElementById('status-right')
  const observer = new MutationObserver(records => { renders += records.length })
  let renders = 0
  observer.observe(right, { childList: true })
  const settle = () => new Promise(resolve => setTimeout(resolve, 210))
  chrome.scheduleRenderStatus()
  chrome.scheduleRenderStatus()
  session.dirty = true
  chrome.refreshSaveButton()
  const instant = [renders, chrome.elements.saveBtn.disabled]
  await settle()
  const typed = [renders, right.textContent.includes('未保存')]
  chrome.scheduleRenderStatus()
  chrome.relabel()
  await settle()
  observer.disconnect()
  session.source = null
  chrome.renderStatus()
  return [instant, typed, renders, left.textContent, right.textContent]
}, [[0, false], [1, true], 2, '', ''])

await verify('同一轮打印只打开一次系统对话框，结束后释放打印样式', async () => {
  const { chrome } = window.__chrome
  const prints = []
  window.print = () => prints.push(document.documentElement.classList.contains('printing'))
  await Promise.all([chrome.runExportPdf(), chrome.runExportPdf()])
  return [prints, document.documentElement.classList.contains('printing')]
}, [[true], false])

await verify('打印布局等待期间同路径重开，不能把新正文送去打印', async () => {
  const { chrome, open } = window.__chrome
  let prints = 0
  window.print = () => prints++
  const pending = chrome.runExportPdf()
  requestAnimationFrame(() => open())
  await pending
  return [prints, document.documentElement.classList.contains('printing')]
}, [0, false])

await verify('切语言保留窗口按钮和打开的灯箱，关闭后焦点与滚动状态恢复', async () => {
  const { getSettings, setSettings } = await import('/src/settings.ts')
  const { showSvgInLightbox, hideLightbox } = await import('/src/lightbox.ts')
  const button = document.querySelector('.win-btn')
  const open = document.querySelector('.empty-new')
  const origin = document.getElementById('settings-btn')
  origin.focus()
  showSvgInLightbox('<svg viewBox="0 0 10 10"></svg>', 'test')
  const close = document.querySelector('.lightbox-close')
  const before = button.ariaLabel
  setSettings({ ...getSettings(), language: 'en' })
  const during = [button.isConnected, button.ariaLabel !== before, button.disabled, document.activeElement === close,
    close.ariaLabel, document.querySelector('.lightbox').hidden, !open.isConnected]
  hideLightbox()
  return [...during, document.activeElement === origin, document.documentElement.classList.contains('lightbox-open')]
}, [true, true, true, true, 'Close', false, true, true, false], true)

await verify('标题只弱化最后一段扩展名，隐藏文件和文件名中的标签按纯文本展示', () => {
  const { chrome } = window.__chrome
  const el = chrome.elements.fileNameEl
  const state = path => {
    chrome.setDocumentTitle(path)
    return [el.textContent, el.querySelector('.titlebar-ext')?.textContent ?? null, !!el.querySelector('b')]
  }
  return [state('C:\\notes\\a.b.md'), state('/tmp/.hidden'), state('/tmp/<b>.txt')]
}, [['a.b.md', '.md', false], ['.hidden', null, false], ['<b>.txt', '.txt', false]])

await verify('打印临时浅色不写入设置，恢复时采用用户最新的主题和缩放', async () => {
  const { beginPrintTheme, getSettings, setSettings } = await import('/src/settings.ts')
  const saved = () => JSON.parse(localStorage.getItem('lector-settings'))
  setSettings({ ...getSettings(), theme: 'dark' })
  const restore = beginPrintTheme()
  const during = [document.documentElement.dataset.theme, getSettings().theme, saved().theme]
  setSettings({ ...getSettings(), theme: 'system', uiZoom: 125 })
  restore()
  return [during, getSettings().theme, saved().theme, saved().uiZoom, document.documentElement.dataset.themeMode]
}, [['light', 'dark', 'dark'], 'system', 'system', 125, 'system'])

await verify('Windows 导出失败后恢复缩放、纸面和遮罩，不回滚新窗口标题或持久化临时主题', async () => {
  const { chrome, open } = window.__chrome
  const { getSettings, setSettings } = await import('/src/settings.ts')
  setSettings({ ...getSettings(), theme: 'dark', uiZoom: 125 }, false)
  const root = document.documentElement
  const log = []
  // 只替换 IPC，保留真实的选择路径、进度、主题切换、打印布局和 finally。
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: 'main' } },
    async invoke(cmd, args) {
      if (cmd === 'plugin:dialog|save') {
        log.push([args.options.defaultPath, root.dataset.theme])
        return 'C:/export.pdf'
      }
      if (cmd === 'set_zoom') log.push(args.scale)
      if (cmd === 'save_settings') log.push('persisted')
      if (cmd === 'print_to_pdf') {
        log.push([args.path, root.dataset.theme, getSettings().theme, root.classList.contains('printing')])
        open('/test/b.md')
        chrome.setDocumentTitle('/test/b.md')
        throw new Error('printer failed')
      }
    },
  }
  await chrome.runExportPdf()
  return [log, root.dataset.theme, document.title, !!document.querySelector('.pdf-exporting, .pdf-busy, .printing'),
    !!document.querySelector('#lector-toast')]
}, [[['a.pdf', 'dark'], 1, ['C:/export.pdf', 'light', 'dark', true], 1.25], 'dark', 'b.md — Lector', false, false])

await browser.close()
