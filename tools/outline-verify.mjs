// 在真实滚动容器里固定标题位置，单独控制块表、DOM 挂载和滚动的先后顺序。
import assert from 'node:assert/strict'
import { launchBrowser, exitSkipped } from './browser.mjs'

const browser = await launchBrowser()
if (!browser) exitSkipped('大纲', process.argv.includes('--strict'))
const url = process.argv[2] ?? 'http://localhost:5199/'

async function fixture() {
  const { createOutline } = await import('/src/outline.ts')
  const body = document.createElement('div')
  const contentEl = document.createElement('div')
  body.style.cssText = 'position:fixed;top:0;width:260px;height:300px;overflow:auto'
  contentEl.style.cssText = 'position:fixed;top:50px;left:300px;width:350px;height:200px;overflow:auto'
  const spacer = document.createElement('div')
  spacer.style.height = '1500px'
  contentEl.append(spacer)
  document.body.append(body, contentEl)
  const state = { open: true, mode: 'read', scans: 0, measurements: 0 }
  const blocks = []
  const elements = new Map()
  function heading(id, depth, value, top) {
    blocks.push({ kind: 'heading', id, raw: value, mdast: { depth, children: [{ type: 'text', value }] } })
    const el = document.createElement('div')
    el.style.cssText = 'position:absolute;height:20px;top:' + top + 'px'
    const rect = el.getBoundingClientRect.bind(el)
    el.getBoundingClientRect = () => { state.measurements++; return rect() }
    elements.set(id, el)
    contentEl.append(el)
  }
  heading('a', 1, '同名', 0)
  heading('b', 2, '分支', 200)
  heading('c', 4, '<em>子节</em>', 400)
  heading('d', 1, '同名', 600)
  heading('e', 2, '尾节', 800)
  const outline = createOutline({
    contentEl,
    sidebar: { body, isOpen: () => state.open, toggle: () => { state.open = !state.open } },
    getBlocks() { state.scans++; return blocks },
    getBlockElement: id => elements.get(id),
    isSourceDocument: () => state.mode === 'source',
    isLargeDocument: () => state.mode === 'large',
  })
  const row = id => body.querySelector('[data-block-id="' + id + '"]')
  const twisty = id => row(id).previousElementSibling
  const current = () => [...body.querySelectorAll('.active[aria-current="true"]')].map(el => el.dataset.blockId)
  const frame = () => new Promise(resolve => requestAnimationFrame(() => resolve()))
  const scroll = top => { contentEl.scrollTop = top; outline.updateActiveHeading() }
  window.fixture = { outline, body, contentEl, blocks, elements, state, row, twisty, current, frame, scroll }
}

async function check(name, run, expected) {
  const page = await browser.newPage()
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  try {
    await page.goto(url + '?doc=empty')
    await page.waitForSelector('.empty-open')
    await page.evaluate(fixture)
    assert.deepEqual(await page.evaluate(run), expected)
    assert.deepEqual(errors, [])
    console.log('PASS', name)
  } catch (error) {
    console.error('FAIL', name, error)
    process.exitCode = 1
  } finally {
    await page.close()
  }
}

await check('跨级祖先、同名分支与手动折叠同步，刷新保留焦点', async () => {
  const { outline, row, twisty, current, frame, scroll, body, state } = window.fixture
  outline.renderOutline()
  const expanded = () => ['a', 'b', 'd'].map(id => twisty(id).getAttribute('aria-expanded'))
  const ancestors = () => [...body.querySelectorAll('.ancestor')].map(el => el.dataset.blockId)
  const button = twisty('a')
  twisty('b').click()
  button.focus()
  button.querySelector('svg').dispatchEvent(new MouseEvent('click', { bubbles: true }))
  const folded = expanded()
  outline.refresh()
  outline.refresh()
  await frame()
  const focused = document.activeElement === button
  scroll(350)
  const revealed = [expanded(), current(), ancestors(), localStorage.getItem('lector-outline-collapsed')]
  button.click()
  scroll(352)
  const manual = expanded()
  scroll(610)
  return { folded, focused, scans: state.scans, revealed, manual, moved: [current(), ancestors()],
    literal: row('c').textContent, markup: !!row('c').querySelector('em'), leaf: twisty('c').tabIndex }
}, {
  folded: ['false', 'false', 'false'], focused: true, scans: 2,
  revealed: [['true', 'true', 'true'], ['c'], ['a', 'b'], '[]'],
  manual: ['false', 'true', 'false'], moved: [['d'], []], literal: '<em>子节</em>', markup: false, leaf: -1,
})

await check('延迟挂载补测，滚动复用坐标，宽度变化和等高重排失效', async () => {
  const { outline, current, contentEl, elements, state, scroll, frame, row } = window.fixture
  const last = elements.get('e')
  last.remove()
  contentEl.scrollTop = 790
  outline.renderOutline()
  const before = current()
  contentEl.append(last)
  await frame()
  const after = current()
  const reads = state.measurements
  scroll(788)
  scroll(780)
  const reused = state.measurements === reads
  last.style.top = '950px'
  contentEl.style.width = '320px'
  await frame()
  await frame()
  const resized = current()
  last.style.top = '800px'
  outline.refresh()
  await frame()
  const moved = current()
  row('c').querySelector('span').click()
  const jumped = [contentEl.scrollTop, current()]
  elements.delete('e')
  row('e').click()
  return { before, after, reused, resized, moved, jumped, missing: current() }
}, { before: ['d'], after: ['e'], reused: true, resized: ['d'], moved: ['e'], jumped: [400, ['c']], missing: ['c'] })

await check('重置和收起取消刷新与挂载监听，旧行不能操作复用 id 的新文档', async () => {
  const { outline, contentEl, body, row, twisty, elements, state, frame, current } = window.fixture
  const last = elements.get('e')
  last.remove()
  outline.renderOutline()
  const oldRow = row('d')
  const oldTwisty = twisty('a')
  outline.refresh()
  outline.reset()
  contentEl.append(last)
  await frame()
  const cleared = [body.childElementCount, state.scans, state.measurements]
  outline.renderOutline()
  oldTwisty.click()
  oldRow.click()
  const fresh = [current(), contentEl.scrollTop, localStorage.getItem('lector-outline-collapsed')]
  outline.refresh()
  outline.toggleOutline()
  contentEl.scrollTop = 350
  outline.updateActiveHeading()
  outline.refresh()
  await frame()
  const hidden = [state.scans, state.measurements]
  outline.toggleOutline()
  return { cleared, fresh, hidden, reopened: current() }
}, { cleared: [0, 1, 4], fresh: [['a'], 0, null], hidden: [2, 9], reopened: ['c'] })

await check('源码和大文件分别提示，切回相同标题和切换语言均更新', async () => {
  const { outline, body, state, blocks, frame, current } = window.fixture
  const { applyLanguage, t } = await import('/src/i18n.ts')
  applyLanguage('zh-CN')
  outline.renderOutline()
  async function matches(mode, key) {
    state.mode = mode
    outline.refresh()
    await frame()
    return body.querySelector('.outline-empty')?.textContent === t(key)
  }
  const source = await matches('source', 'outlineSourceUnavailable')
  const large = await matches('large', 'outlineLargeUnavailable')
  applyLanguage('en')
  const translated = await matches('large', 'outlineLargeUnavailable')
  state.mode = 'read'
  outline.renderOutline()
  const restored = current()
  blocks.length = 0
  const empty = await matches('read', 'outlineEmpty')
  return { source, large, translated, restored, empty, scans: state.scans }
}, { source: true, large: true, translated: true, restored: ['a'], empty: true, scans: 3 })

await check('同路径重开时重置通知可重入，关闭文档也清理大纲', async () => {
  const { createDocumentEditor } = await import('/src/documentEditor.ts')
  const { contentEl } = window.fixture
  const editor = createDocumentEditor({ contentEl })
  const { file } = editor
  const events = []
  const path = '/sample.md'
  file.loadSession(path, '# 开始')
  const stop = editor.subscribeView({
    onModeChange() {}, onDirty() {}, onStatus() {}, refreshOutline() {},
    restoreReadingPosition() {}, scheduleRecordPosition() {},
    resetOutline() {
      events.push('reset')
      if (events.length === 1) file.loadSession(path, '# 新')
    },
    renderOutline() { events.push(editor.allRawText()) },
  })
  file.loadSession(path, '# 旧')
  const text = editor.allRawText()
  file.resetDocument()
  stop()
  return { text, events }
}, { text: '# 新', events: ['reset', 'reset', '# 新', 'reset'] })

await browser.close()
