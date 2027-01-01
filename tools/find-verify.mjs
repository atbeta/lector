// 真实块预览与两种整篇 CM 走同一个面板。用可计数的宿主单独验证防抖和释放。
import assert from 'node:assert/strict'
import { exitSkipped, launchBrowser } from './browser.mjs'
import { mountControllers } from './controller-fixture.mjs'

const browser = await launchBrowser()
if (!browser) exitSkipped('查找', process.argv.includes('--strict'))
const url = process.argv[2] ?? 'http://localhost:5199/'

async function verify(name, run, expected, arg) {
  const page = await browser.newPage()
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  try {
    await page.goto(url + '?doc=empty')
    await page.waitForSelector('.empty-new')
    await page.evaluate(mountControllers)
    await page.evaluate(async () => {
      window.findApi = await import('/src/findBar.ts')
      window.control = name => document.querySelector('.find-' + name)
      window.search = value => {
        control('input').value = value
        control('input').dispatchEvent(new Event('input'))
      }
      window.press = (key, options) => control('input').dispatchEvent(
        new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key, ...options }),
      )
      window.settled = () => new Promise(resolve => setTimeout(resolve, 180))
    })
    assert.deepEqual(await page.evaluate(run, arg), expected)
    assert.deepEqual(errors, [])
    console.log('PASS', name)
  } catch (error) {
    console.error('FAIL', name, error)
    process.exitCode = 1
  } finally {
    await page.close()
  }
}

await verify('块内逐处导航、首尾循环，静默刷新和预览重绘不滚动，不碰其他正文', async () => {
  const { editor, contentEl } = window.__it
  const raw = 'red red\n\nblue\n\nred'
  editor.file.loadSession('/review/find.md', raw)
  await editor.render()
  const other = document.getElementById('content')
  other.appendChild(document.createTextNode('red'))
  const scrolls = []
  Element.prototype.scrollIntoView = function () {
    scrolls.push([...contentEl.querySelectorAll('mark.find-hit')].indexOf(this))
  }
  editor.openFind()
  search('red')
  const marks = () => [...contentEl.querySelectorAll('mark.find-hit')]
  const initial = marks()
  const state = () => [control('count').textContent, marks().length,
    ...marks().flatMap((m, i) => m.classList.contains('find-hit--current') ? [i] : [])]
  const first = state()
  editor.openFind()
  press('Enter', { isComposing: true })
  press('Escape', { isComposing: true })
  press('Enter')
  const second = state()
  control('next').click()
  const third = state()
  control('next').click()
  press('Enter', { shiftKey: true })
  const reused = marks().every((m, i) => m === initial[i])
  findApi.refreshFindBar(contentEl)
  findApi.closeFindBar(other)
  const refreshed = state()
  await editor.setViewMode('edit')
  editor.focusBlock(editor.getSession().blocks.at(-1).id)
  await editor.setViewMode('read')
  const restored = state()
  press('Escape')
  return [first, second, third, reused, refreshed, restored, scrolls, !!control('bar'), marks().length,
    !!other.querySelector('mark.find-hit'), editor.file.captureSave().content === raw, editor.file.state().dirty]
}, [['1/3', 3, 0], ['2/3', 3, 1], ['3/3', 3, 2], true, ['3/3', 3, 2], ['3/3', 3, 2],
  [0, 1, 2, 0, 2], false, 0, false, true, false])

await verify('解析期间禁止部分替换，完成后支持捕获组，过期按钮和监听器失效', () => {
  const { contentEl } = window.__it
  const blocks = [{ id: 'a', raw: 'ab' }, { id: 'b', kind: 'pending', raw: 'ab' }]
  const writes = []
  const host = {
    kind: 'blocks', getBlocks: () => blocks, scrollTo() {},
    replaceAll: (from, to, opts) => writes.push([from, to, opts.regex]),
  }
  findApi.findBar(host, contentEl)
  control('expand').click()
  const focused = document.activeElement === control('replace')
  control('regex').click()
  search('(a)b')
  control('replace').value = '$1'
  const button = control('replaceall')
  const pending = [button.disabled, !!button.title, control('count').textContent]
  button.click()
  blocks[1].kind = 'paragraph'
  findApi.refreshFindBar(contentEl)
  const ready = [button.disabled, !!button.title, control('count').textContent]
  button.click()
  const old = control('input')
  control('close').click()
  findApi.findBar(host, contentEl)
  search('b')
  button.click()
  old.dispatchEvent(new Event('input'))
  const count = control('count').textContent
  press('Escape')
  return [focused, pending, ready, writes, count, !!control('bar')]
}, [true, [true, true, '1/1'], [false, false, '1/2'], [['(a)b', '$1', true]], '1/2', false])

await verify('正则全部替换跳过零宽命中，保留命名捕获和原始行尾', async () => {
  const { editor } = window.__it
  editor.file.loadSession('/review/regex.md', 'baaaba\r\n\r\nb')
  await editor.render()
  editor.openFind()
  control('regex').click()
  search('(?<run>a*)')
  const before = control('count').textContent
  control('replace').value = '[$<run>]'
  control('replaceall').click()
  await editor.render()
  return [before, editor.file.captureSave().content]
}, ['1/2', 'b[aaa]b[a]\r\n\r\nb'])

await verify('整篇连续输入合并，回车取消尾调，导航复用结果，关闭释放订阅与计时器', async () => {
  const { contentEl } = window.__it
  let scans = 0
  let released = 0
  let clears = 0
  const events = []
  const host = {
    kind: 'source',
    getDoc() {
      scans++
      return { lines: 1, line: () => ({ from: 0, text: 'a b a' }) }
    },
    reveal: (hits, index, scroll) => events.push([hits.length, index, scroll]),
    clear: () => clears++,
  }
  findApi.findBar(host, contentEl, () => () => released++)
  search('b')
  search('a')
  press('Enter')
  await settled()
  control('prev').click()
  const before = scans
  findApi.refreshFindBar(contentEl)
  search('b')
  control('case').click()
  await settled()
  search('a')
  const old = control('next')
  findApi.closeFindBar()
  findApi.closeFindBar()
  old.click()
  await settled()
  return [before, scans, events, released, clears]
}, [1, 3, [[2, 1, true], [2, 0, true], [2, 0, false], [1, 0, true]], 1, 2])

for (const large of [false, true]) {
  await verify((large ? '大文件' : '源码档') + '编辑后自动重算，切文档取消未执行的查询', async large => {
    const { editor } = window.__it
    editor.file.loadSession('/review/source.md', 'xx yy xx', 1, large ? 22000000 : 8)
    await editor.setViewMode('source')
    const view = editor.getCmView()
    editor.openFind()
    control('expand').click()
    search('xx')
    await settled()
    const state = () => [control('count').textContent, view.dom.querySelectorAll('.find-hit').length,
      view.dom.querySelectorAll('.find-hit--current').length]
    const before = state()
    view.dispatch({ changes: { from: 0, to: 2, insert: 'zz' } })
    await settled()
    const after = state()
    const hidden = control('expand').hidden && control('replace-row').hidden
    search('yy')
    editor.file.loadSession('/review/next.md', 'yy')
    await settled()
    return [before, after, hidden, !!control('bar'), !!control('hit'), editor.file.captureSave().content]
  }, [['1/2', 2, 1], ['1/1', 1, 1], true, false, false, 'yy'], large)
}

await verify('替换回调里同步换文档并重新查找，旧面板不再读取或清除新正文', () => {
  const { contentEl } = window.__it
  let oldReads = 0
  let replaced = false
  const oldHost = {
    kind: 'blocks',
    getBlocks() {
      if (replaced) oldReads++
      return [{ id: 'old', raw: 'old' }]
    },
    scrollTo() {},
    replaceAll() {
      replaced = true
      findApi.closeFindBar(contentEl)
      contentEl.innerHTML = '<div class="block" data-block-id="new">new new</div>'
      findApi.findBar({
        kind: 'blocks', getBlocks: () => [{ id: 'new', raw: 'new new' }], scrollTo() {}, replaceAll() {},
      }, contentEl)
      search('new')
    },
  }
  findApi.findBar(oldHost, contentEl)
  search('old')
  control('replaceall').click()
  const before = [oldReads, control('count').textContent, contentEl.querySelectorAll('mark.find-hit').length]
  window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }))
  const kept = !!control('bar')
  window.dispatchEvent(new PageTransitionEvent('pagehide'))
  return [before, kept, !!control('bar'), contentEl.innerHTML]
}, [[0, '1/2', 2], true, false, '<div class="block" data-block-id="new">new new</div>'])

await browser.close()
