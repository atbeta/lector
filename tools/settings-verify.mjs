// 使用真实入口和设置存储。选应用和测试上传只返回模拟回执，不执行外部命令。
import assert from 'node:assert/strict'
import { exitSkipped, launchBrowser } from './browser.mjs'

const browser = await launchBrowser()
if (!browser) exitSkipped('设置面板', process.argv.includes('--strict'))
const url = process.argv[2] ?? 'http://localhost:5199/'

async function verify(name, run, expected) {
  const page = await browser.newPage({ locale: 'zh-CN' })
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  try {
    await page.route(u => u.pathname.endsWith('/shell-web/src/platform.ts') && !u.searchParams.has('real'), route => {
      const original = new URL(route.request().url())
      original.searchParams.set('real', '1')
      return route.fulfill({
        contentType: 'text/javascript',
        body: `
          export * from ${JSON.stringify(original.href)}
          export function pickAppPath() {
            return new Promise(resolve => { window.finishPick = resolve })
          }
          export function testImageCommand(...args) {
            return new Promise((resolve, reject) => window.tests.push({ args, resolve, reject }))
          }
        `,
      })
    })
    await page.goto(url + '?doc=empty')
    await page.waitForSelector('.empty-new', { timeout: 5000 })
    await page.evaluate(async () => {
      const module = path => import(performance.getEntriesByType('resource').find(r => new URL(r.name).pathname === path).name)
      const modal = await module('/src/settingsModal.ts')
      const { getSettings, setSettings } = await module('/src/settings.ts')
      window.tests = []
      window.closedCount = 0
      window.it = {
        ...modal, getSettings,
        patch: changes => setSettings({ ...getSettings(), ...changes }, false),
        open: () => modal.openSettingsModal(() => window.closedCount++),
        find: selector => document.querySelector(selector),
        key: (key, ctrlKey = false) => document.dispatchEvent(new KeyboardEvent('keydown', {
          key, ctrlKey, cancelable: true, bubbles: true,
        })),
        frame: () => new Promise(resolve => requestAnimationFrame(resolve)),
      }
      window.it.open()
    })
    assert.deepEqual(await page.evaluate(run), expected)
    assert.deepEqual(errors, [])
    console.log('PASS', name)
  } catch (error) {
    process.exitCode = 1
    console.error('FAIL', name, error.message)
  } finally {
    await page.close()
  }
}

await verify('直接关闭只通知一次，旧按钮、快捷键和排队的画廊刷新均失效', async () => {
  const { closeSettingsModal, open, find, key, patch, frame } = window.it
  const old = find('.settings-footer .btn-primary')
  const gallery = find('.theme-preview')
  const container = gallery.parentNode
  patch({ fontSize: 24 })
  closeSettingsModal()
  closeSettingsModal()
  const afterClose = window.closedCount
  key('Escape')
  open()
  old.click()
  await frame()
  return [afterClose, window.closedCount, !!find('.settings-card'), container.contains(gallery)]
}, [1, 1, true, true])

await verify('切语言保留当前分区和回调，只有真正关闭才通知', () => {
  const { find, key, open } = window.it
  open()
  find('.settings-nav-item[data-section="appearance"]').click()
  find('.seg-item[data-v="en"]').click()
  const before = [window.closedCount, find('.settings-nav-item.active').dataset.section, document.documentElement.lang]
  key('Escape')
  key('Escape')
  return [...before, window.closedCount, !!find('.settings-card')]
}, [0, 'appearance', 'en', 1, false])

await verify('打开后焦点进入设置，输入法组合期间不关窗，Esc 不透传且关闭后归还焦点', () => {
  const { closeSettingsModal, find, open, key } = window.it
  closeSettingsModal()
  const trigger = find('#settings-btn')
  trigger.focus()
  open()
  const inside = find('.settings-card').contains(document.activeElement)
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', isComposing: true, bubbles: true }))
  const composing = !!find('.settings-card')
  let leaked = false
  window.addEventListener('keydown', () => { leaked = true }, { once: true })
  key('Escape')
  return [inside, composing, leaked, document.activeElement === trigger]
}, [true, true, false, true])

await verify('搜索不重建控件，切分区清除查找，点卡片不关闭，点遮罩关闭', () => {
  const { find, key } = window.it
  key('f', true)
  const search = find('.settings-search')
  const focused = document.activeElement === search
  const slider = find('.settings-group[data-section="reading"] .slider')
  search.value = 'no-matches-9876'
  search.dispatchEvent(new Event('input'))
  const empty = !find('.settings-empty').hidden
  find('.settings-nav-item[data-section="reading"]').click()
  find('.settings-card').click()
  const same = slider === find('.settings-group:not([hidden]) .slider')
  find('.modal-backdrop').click()
  return [focused, empty, search.value, same, window.closedCount]
}, [true, true, '', true, 1])

await verify('恢复默认同步普通开关、图片超时、外部应用与参数', () => {
  const { find, patch } = window.it
  const read = () => [
    find('[data-section="editing"].settings-group .switch').getAttribute('aria-checked'),
    find('[data-section="images"].settings-group .slider-value').textContent,
    document.querySelectorAll('.app-item').length,
    [...document.querySelectorAll('.settings-group[data-section="files"] input')].at(-1).value,
  ]
  patch({ autoCharacterPairs: false, imageCommandTimeoutMs: 42000, externalApp: 'code', externalAppArgs: ['-r'] })
  const before = read()
  window.confirm = () => true
  find('.settings-footer .btn').click()
  return [before, read()]
}, [['false', '42s', 2, '-r'], ['true', '30s', 1, '']])

await verify('编辑中的参数保留空格和光标，失焦时采用规范值，关闭后旧输入不再写设置', () => {
  const { find, patch, getSettings, closeSettingsModal } = window.it
  find('.settings-nav-item[data-section="images"]').click()
  const field = find('[data-field="imageCommandArgs"]')
  field.focus()
  field.value = '-r  -s '
  field.setSelectionRange(2, 2)
  field.dispatchEvent(new Event('input'))
  patch({ fontSize: 23 })
  const draft = [field.value, field.selectionStart]
  field.blur()
  const value = field.value
  closeSettingsModal()
  field.value = 'stale'
  field.dispatchEvent(new Event('input'))
  return [draft, value, getSettings().imageCommandArgs, getSettings().fontSize]
}, [['-r  -s ', 2], '-r -s', ['-r', '-s'], 23])

await verify('选择器回执晚于关闭和重开，不能给新弹窗写入旧路径', async () => {
  const { find, closeSettingsModal, open, getSettings, frame } = window.it
  find('.settings-inline button').click()
  closeSettingsModal()
  open()
  window.finishPick('/usr/bin/late')
  await frame()
  return [getSettings().externalApp, getSettings().externalAppRecent]
}, ['', []])

await verify('选择器等待期间恢复默认，迟到的结果不能重新加入列表', async () => {
  const { find, getSettings, frame } = window.it
  find('.settings-inline button').click()
  window.confirm = () => true
  find('.settings-footer .btn').click()
  window.finishPick('/usr/bin/late')
  await frame()
  return [getSettings().externalApp, getSettings().externalAppRecent]
}, ['', []])

await verify('外部应用手输支持输入法，键盘移除不误选，列表只在应用变化时刷新', () => {
  const { find, getSettings, patch } = window.it
  const input = find('.settings-inline input')
  input.value = '/usr/bin/new'
  const enter = (el, composing = false) => el.dispatchEvent(new KeyboardEvent('keydown', {
    key: 'Enter', bubbles: true, isComposing: composing, cancelable: true,
  }))
  enter(input, true)
  const composing = getSettings().externalApp
  enter(input)
  const added = getSettings().externalApp
  find('.app-item').click()
  const remove = find('.app-item-remove')
  patch({ fontSize: 22 })
  const same = remove === find('.app-item-remove')
  enter(remove)
  const selected = getSettings().externalApp
  remove.click()
  return [composing, added, same, selected, getSettings().externalAppRecent]
}, ['', '/usr/bin/new', true, '', []])

await verify('面板写入可在重开后读取，Mermaid 错误提示随配置更新和清空', () => {
  const { find, closeSettingsModal, open, patch } = window.it
  const field = find('.settings-mermaid-row textarea')
  field.value = '{'
  field.dispatchEvent(new Event('input'))
  closeSettingsModal()
  open()
  const hint = find('.settings-mermaid-row .row-hint')
  const before = [JSON.parse(localStorage.getItem('lector-settings')).mermaidConfig, hint.dataset.invalid]
  patch({ mermaidConfig: '' })
  return [before, hint.dataset.invalid, !!hint.querySelector('code')]
}, [['{', 'true'], 'false', true])

await verify('图床测试等待时禁止重复执行，改过参数后丢弃旧结果', async () => {
  const { patch, find, frame } = window.it
  patch({ imageCommand: 'picgo upload', imageCommandArgs: ['-d'], imageCommandTimeoutMs: 42000 })
  const button = find('.settings-test-row button')
  button.click()
  patch({ fontSize: 23 })
  button.click()
  patch({ imageCommandArgs: ['-r'] })
  window.tests[0].resolve({ ok: true, url: 'https://example.org/old' })
  await frame()
  return [window.tests.length, window.tests[0].args, find('.settings-test-row .row-hint').textContent, button.disabled]
}, [1, ['picgo', ['upload', '-d'], 42000], '', false])

await verify('图床测试失败显示原因，IPC 拒绝后仍可重试', async () => {
  const { patch, find, frame } = window.it
  patch({ imageCommand: 'picgo upload' })
  const button = find('.settings-test-row button')
  const result = find('.settings-test-row .row-hint')
  button.click()
  window.tests[0].resolve({ ok: false, error: 'offline' })
  await frame()
  const first = result.textContent
  button.click()
  window.tests[1].reject(new Error('cancelled'))
  await frame()
  return [first, result.dataset.invalid, result.textContent.includes('cancelled'), button.disabled]
}, ['命令执行失败：offline', 'true', true, false])

await verify('页面缓存保留设置，退出只释放一次', () => {
  const { find, key } = window.it
  const hide = persisted => window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted }))
  hide(true)
  const cached = !!find('.settings-card')
  hide(false)
  const closed = !find('.settings-card')
  key('Escape')
  return [cached, closed, window.closedCount]
}, [true, true, 1])

await browser.close()
