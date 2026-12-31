// 单独装配一次窗口事件，避免真实入口的全局快捷键遮住重复绑定或卸载失败。
import assert from 'node:assert/strict'
import { launchBrowser, exitSkipped } from './browser.mjs'
import { mountControllers } from './controller-fixture.mjs'

const browser = await launchBrowser()
if (!browser) exitSkipped('交互绑定', process.argv.includes('--strict'))
const url = process.argv[2] ?? 'http://localhost:5199/'

async function setup() {
  const { bindAppEvents, bindReadingEvents } = await import('/src/appBindings.ts')
  const { editor, files, contentEl, setMode } = window.__it
  const events = []
  const buttons = ['openBtn', 'saveBtn', 'appearanceBtn', 'settingsBtn', 'outlineBtn', 'fileMoreBtn']
  const elements = { contentEl }
  for (const name of buttons) elements[name] = document.createElement('button')
  const chrome = {
    elements, renderStatus: () => events.push('status'),
    setStatusActions(actions) {
      chrome.actions = actions
      return () => { chrome.actions = null }
    },
  }
  const deps = {
    editor, chrome, outline: { toggleOutline: () => events.push('outline') },
    menus: { onContextMenu() {}, openBlockMenu: () => events.push('block'), openFileMenu: () => events.push('file') },
    files: { ...files, persistToDisk: () => events.push('save'), openFromShellOrDialog: () => events.push('open') },
    insertImageAtCaret: current => { events.push('image'); deps.current = current },
    onMenu: async callback => { deps.menu = callback; return () => events.push('off') },
  }
  const key = (key, init = {}) => {
    const event = new KeyboardEvent('keydown', { key, cancelable: true, ...init })
    window.dispatchEvent(event)
    return event.defaultPrevented
  }
  const edit = async (text = '甲\n\n乙') => {
    files.loadSession('/review/bindings.md', text)
    await setMode('edit')
    await editor.render()
    editor.focusBlock(editor.getSession().blocks[0].id)
  }
  Object.assign(window.__it, { events, deps, chrome, elements, key, edit,
    bind: () => bindAppEvents(deps), bindReadingEvents })
}

async function verify(name, test, expected, real = false) {
  const page = await browser.newPage()
  const errors = []
  page.on('pageerror', e => errors.push(String(e)))
  try {
    if (!real) await page.route('**/src/main.ts*', route => route.fulfill({ contentType: 'text/javascript', body: '' }))
    await page.goto(url + '?doc=empty')
    if (!real) {
      await page.evaluate(mountControllers)
      await page.evaluate(setup)
    } else await page.waitForSelector('.empty-new', { timeout: 3000 })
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

await verify('源码档和表单能直接输入问号', async () => {
  const { bind, editor, files, key, setMode } = window.__it
  bind()
  files.loadSession('/review/source.md', 'abc')
  await setMode('source')
  editor.getCmView().focus()
  const source = key('?', { shiftKey: true })
  const input = document.createElement('input')
  document.body.append(input)
  input.focus()
  return [source, key('?', { shiftKey: true }), !!document.querySelector('.shortcuts-pop')]
}, [false, false, false])

await verify('组合输入的 Esc 和 229 键不拆掉聚焦编辑器', async () => {
  const { bind, editor, key, edit } = window.__it
  bind()
  await edit()
  const view = editor.getCmView()
  return [key('Escape', { isComposing: true }), key('Escape', { keyCode: 229 }), view === editor.getCmView()]
}, [false, false, true])

await verify('重复绑定后按钮、状态行和快捷键只执行一次，旧释放函数不影响新绑定', async () => {
  const { bind, chrome, elements, events, key } = window.__it
  const first = bind()
  const oldSave = chrome.actions.onSaveNow
  const stop = bind()
  first?.()
  oldSave()
  elements.openBtn.click()
  elements.fileMoreBtn.click()
  key('s', { ctrlKey: true })
  chrome.actions.onSaveNow()
  stop?.()
  stop?.()
  elements.openBtn.click()
  const intercepted = key('s', { ctrlKey: true })
  await Promise.resolve()
  return [events, intercepted, !!chrome.actions]
}, [['open', 'file', 'save', 'save', 'off', 'off'], false, false])

await verify('原生菜单绕开禁用按钮，阅读档阻止插图，切档后选图请求失效', async () => {
  const { bind, edit, setMode, deps, events, elements } = window.__it
  bind()
  await edit()
  elements.saveBtn.disabled = true
  for (const action of ['save', 'open', 'outline', 'unknown', 'insert-image']) deps.menu(action)
  const valid = deps.current()
  await setMode('read')
  deps.menu('insert-image')
  return [events, valid, deps.current()]
}, [['save', 'open', 'outline', 'image'], true, false])

await verify('壳监听迟到只退订一次，卸载后的回调不能保存', async () => {
  const { bind, deps, events } = window.__it
  let ready
  deps.onMenu = callback => new Promise(resolve => { deps.menu = callback; ready = resolve })
  const stop = bind()
  stop()
  deps.menu('save')
  ready(() => events.push('off'))
  await Promise.resolve()
  stop()
  deps.menu('save')
  return events
}, ['off'])

await verify('释放绑定会取消排队中的插段，并保留当前块和正文', async () => {
  const { bind, edit, editor, key } = window.__it
  const stop = bind()
  await edit()
  const view = editor.getCmView()
  const handled = key('Enter', { ctrlKey: true, shiftKey: true })
  stop?.()
  await new Promise(resolve => setTimeout(resolve, 10))
  return [handled, editor.allRawText(), view === editor.getCmView()]
}, [true, '甲\n\n乙', true])

await verify('阅读滚动按帧合并，只跟随当前滚动容器，释放后取消帧和滚动提示', async () => {
  const { bindReadingEvents, contentEl, events } = window.__it
  const other = document.createElement('div')
  contentEl.append(other)
  let active = contentEl
  const stop = bindReadingEvents({ contentEl, getScroller: () => active,
    sidebar: { sync: () => events.push('resize') }, renderStatus() {},
    outline: { updateActiveHeading: () => events.push('heading') },
    positions: { scheduleRecordPosition: () => events.push('record') },
  })
  const scroll = el => el.dispatchEvent(new Event('scroll'))
  const frame = () => new Promise(resolve => requestAnimationFrame(resolve))
  scroll(other)
  scroll(contentEl)
  scroll(contentEl)
  await frame()
  active = other
  scroll(contentEl)
  await frame()
  scroll(other)
  window.dispatchEvent(new Event('resize'))
  stop?.()
  scroll(other)
  await frame()
  return [events, document.documentElement.classList.contains('is-scrolling')]
}, [['record', 'heading', 'record'], false])

await verify('帧内切换滚动层时丢弃旧高亮，新滚动层仍可在同帧接手', async () => {
  const { bindReadingEvents, contentEl, events } = window.__it
  const other = document.createElement('div')
  contentEl.append(other)
  let active = contentEl
  const stop = bindReadingEvents({ contentEl, getScroller: () => active,
    sidebar: { sync() {} }, renderStatus() {},
    outline: { updateActiveHeading: () => events.push('heading') },
    positions: { scheduleRecordPosition: () => events.push(active === contentEl ? 'block' : 'whole') },
  })
  const scroll = () => active.dispatchEvent(new Event('scroll'))
  scroll()
  active = other
  await new Promise(resolve => requestAnimationFrame(resolve))
  scroll()
  active = contentEl
  scroll()
  await new Promise(resolve => requestAnimationFrame(resolve))
  stop()
  return events
}, ['block', 'whole', 'block', 'heading'])

await verify('缓存页面保留快捷键，真正离开后解除快捷键', () => {
  const press = () => !window.dispatchEvent(new KeyboardEvent('keydown', { key: '2', ctrlKey: true, cancelable: true }))
  window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }))
  const cached = press()
  window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: false }))
  return [cached, press()]
}, [true, false], true)

await verify('修饰滚轮独立节流，已消费和零位移事件不缩放，解绑后不刷新状态行', async () => {
  const { bind, events, key } = window.__it
  const stop = bind()
  const wheel = (deltaY, consumed = false) => {
    const event = new WheelEvent('wheel', { ctrlKey: true, deltaY, cancelable: true })
    if (consumed) event.preventDefault()
    window.dispatchEvent(event)
    return event.defaultPrevented
  }
  // 读取预览环境实际保存的设置，避免复用 Vite 时导入到另一版本的设置模块。
  const zoom = () => JSON.parse(localStorage.getItem('lector-settings') ?? '{}').uiZoom ?? 100
  const start = zoom()
  wheel(-1, true)
  const zero = wheel(0)
  const before = zoom()
  const first = wheel(-1)
  const increased = zoom()
  const second = wheel(1)
  const after = zoom()
  stop()
  const released = wheel(1)
  const next = bind()
  key('0', { ctrlKey: true })
  next()
  await Promise.resolve()
  return [zero, before === start, first, increased > start, second, after === increased, released,
    zoom() === start, events.filter(name => name === 'status').length]
}, [false, true, true, true, true, true, false, true, 2])

await verify('块把手不抢焦点，有选区时链接仍拦截导航，任务框和正文同步', async () => {
  const { bind, events, contentEl, files, editor, setMode } = window.__it
  bind()
  files.loadSession('/review/click.md', '[标题](#target)\n\n- [ ] todo')
  await setMode('edit')
  await editor.render()
  contentEl.querySelector('.block-handle').click()
  const link = contentEl.querySelector('.preview a')
  const selection = window.getSelection()
  selection.selectAllChildren(link)
  const clicked = link.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
  const selected = selection.toString()
  contentEl.querySelector('li.task input').click()
  return [events, clicked, selected, editor.getSession().focusedId, editor.allRawText()]
}, [['block'], false, '标题', null, '[标题](#target)\n\n- [x] todo'])

await verify('释放阅读位置控制器后，待恢复帧与防抖记录都失效', async () => {
  const { createReadingPositionController } = await import('/src/readingPositionController.ts')
  const path = '/review/position.md'
  const el = document.createElement('div')
  Object.defineProperty(el, 'scrollHeight', { value: 1000 })
  Object.defineProperty(el, 'scrollTop', { value: 100, writable: true })
  localStorage.setItem('lector-positions', JSON.stringify({ [path]: { length: 1000, top: 300, at: 1 } }))
  let calls = 0
  const positions = createReadingPositionController({
    getPath: () => path, getScroller: () => el, onRestore: () => calls++,
  })
  positions.restoreReadingPosition()
  positions.scheduleRecordPosition()
  positions.dispose()
  positions.restoreReadingPosition()
  positions.scheduleRecordPosition()
  await new Promise(resolve => setTimeout(resolve, 450))
  return [calls, el.scrollTop, JSON.parse(localStorage.getItem('lector-positions'))[path].top]
}, [0, 100, 300])

await verify('卸载拖放后移除提示，粘贴与拖入图片都不会再消费事件', async () => {
  const { bindImageTransfer } = await import('/src/imageTransfer.ts')
  const data = new DataTransfer()
  data.items.add(new File(['image'], 'a.png', { type: 'image/png' }))
  const { events } = window.__it
  const stop = bindImageTransfer({ getBlocks: () => [], insertFiles: () => events.push('insert') })
  const drag = type => window.dispatchEvent(new DragEvent(type, { dataTransfer: data, cancelable: true }))
  drag('dragover')
  const visible = !!document.querySelector('.drop-overlay')
  stop()
  const paste = window.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, cancelable: true }))
  return [visible, !!document.querySelector('.drop-overlay'), paste, drag('drop'), events]
}, [true, false, true, true, []])

await browser.close()
