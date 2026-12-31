// 使用真实块表和滚动容器，验证首屏返回之后的挂载、重画与释放。
import assert from 'node:assert/strict'
import { launchBrowser, exitSkipped } from './browser.mjs'
import { mountControllers } from './controller-fixture.mjs'

const browser = await launchBrowser()
if (!browser) exitSkipped('块绘制', process.argv.includes('--strict'))
const url = process.argv[2] ?? 'http://localhost:5199/'

async function check(name, test) {
  const page = await browser.newPage()
  page.setDefaultTimeout(6000)
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  try {
    await page.goto(url + '?doc=empty')
    await page.evaluate(mountControllers)
    await page.evaluate(() => {
      window.__it.contentEl.style.cssText = 'position:fixed;inset:0;width:640px;height:400px;overflow:auto'
    })
    await test(page)
    assert.deepEqual(errors, [])
    console.log('PASS', name)
  } catch (error) {
    process.exitCode = 1
    console.error('FAIL', name, error.message)
  } finally {
    await page.close()
  }
}

async function waitForBlocks(page) {
  await page.waitForFunction(() => {
    const { editor, contentEl } = window.__it
    return contentEl.children.length === editor.getSession().blocks.length
  })
}

await check('长文中间插段、撤销和重做均保持块表顺序及相邻节点', async page => {
  await page.evaluate(async () => {
    const { files, setMode } = window.__it
    files.loadSession('/review/order.md', Array.from({ length: 650 }, (_, i) => '段落' + i).join('\n\n'))
    await setMode('edit')
  })
  await waitForBlocks(page)
  const kept = await page.evaluateHandle(() => window.__it.contentEl.children[4])
  for (const action of ['insert', 'undo', 'redo']) {
    await page.evaluate(action => {
      const { editor } = window.__it
      if (action === 'insert') editor.operations.insertParagraphAfter(editor.getSession().blocks[2].id)
      else editor[action]()
    }, action)
    await waitForBlocks(page)
    const result = await page.evaluate(kept => {
      const { editor, contentEl } = window.__it
      const { blocks, focusedId } = editor.getSession()
      return {
        outOfOrder: blocks.findIndex((b, i) => contentEl.children[i]?.dataset.blockId !== b.id),
        kept: kept.isConnected && editor.getBlockElement(kept.dataset.blockId) === kept,
        count: blocks.length,
        focus: contentEl.querySelector('.focused .cm-content')?.closest('.block')?.dataset.blockId === focusedId,
      }
    }, kept)
    assert.equal(result.outOfOrder, -1, action + ' 后首个错位下标 ' + result.outOfOrder)
    assert.equal(result.kept, true)
    assert.equal(result.count, action === 'undo' ? 1299 : 1301)
    if (action !== 'undo') assert.equal(result.focus, true)
  }
})

await check('摘下时停止滚动和布局任务，重挂复用预览，换文档释放原节点', async page => {
  const result = await page.evaluate(async () => {
    const { createBlockRenderer } = await import('/src/blockRenderer.ts')
    const { contentEl } = window.__it
    const paragraph = (id, raw) => ({
      id, kind: 'paragraph', raw, mdast: { type: 'paragraph', children: [{ type: 'text', value: raw }] },
    })
    const session = { source: {}, focusedId: null, blocks: [paragraph('same', 'old')] }
    const renderer = createBlockRenderer({
      contentEl, session, getViewMode: () => 'read', blocksMounted: () => true,
      settings: { math: true, markHighlight: true, emojiShortcodes: false, mermaid: '' },
      mountFocused() {}, onShellsDone() {},
    })
    const frames = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    const draw = () => renderer.render(() => {})
    const delay = () => {
      contentEl.dispatchEvent(new Event('scroll'))
      return renderer.yieldDelay()
    }
    await draw()
    const old = renderer.getElement('same')
    const preview = old.querySelector('.preview')
    const active = delay()
    renderer.detach()
    const detached = delay()
    await frames()
    const dormant = !old.isConnected && !contentEl.classList.contains('blocks-cv')
    await draw()
    await frames()
    const reused = preview.isConnected && contentEl.classList.contains('blocks-cv')
    const resumed = delay()
    renderer.detach()
    renderer.reset()
    const released = !renderer.getElement('same')
    session.blocks = [paragraph('same', 'new')]
    await draw()
    const replaced = !old.isConnected && contentEl.querySelector('p').textContent === 'new'
    renderer.reset()
    await frames()
    const empty = !contentEl.childElementCount && !contentEl.classList.contains('blocks-cv')
    return { active, detached, resumed, dormant, reused, released, replaced, empty }
  })
  assert.deepEqual(result, {
    active: 140, detached: 16, resumed: 140, dormant: true, reused: true, released: true, replaced: true, empty: true,
  })
})

await check('换文档后旧的屏外观察通知不能绘制同 id 的新块', async page => {
  const result = await page.evaluate(async () => {
    const { createBlockRenderer } = await import('/src/blockRenderer.ts')
    const { contentEl } = window.__it
    const original = window.IntersectionObserver
    const observers = []
    class Observer {
      constructor(callback) {
        this.callback = callback
        this.targets = new Set()
        observers.push(this)
      }
      observe(el) { this.targets.add(el) }
      unobserve(el) { this.targets.delete(el) }
      disconnect() { this.targets.clear() }
      deliver(target) { this.callback([{ target, isIntersecting: true }], this) }
    }
    const blocks = text => Array.from({ length: 420 }, (_, i) => ({
      id: String(i), kind: 'paragraph', raw: text, mdast: { type: 'paragraph', children: [{ type: 'text', value: text }] },
    }))
    const session = { source: {}, focusedId: null, blocks: blocks('old') }
    const renderer = createBlockRenderer({
      contentEl, session, getViewMode: () => 'read', blocksMounted: () => true,
      settings: { math: true, markHighlight: true, emojiShortcodes: false, mermaid: '' },
      mountFocused() {}, onShellsDone() {},
    })
    const draw = () => new Promise(resolve => renderer.render(resolve))
    try {
      window.IntersectionObserver = Observer
      await draw()
      const old = observers[0]
      const previous = renderer.getElement('419')
      const observed = old.targets.has(previous)
      renderer.reset()
      session.blocks = blocks('new')
      await draw()
      const next = renderer.getElement('419')
      old.deliver(previous)
      const untouched = !next.childElementCount && !!next.style.minHeight
      observers[1].deliver(next)
      return {
        observed, untouched, disconnected: old.targets.size === 0,
        text: next.querySelector('p')?.textContent,
        released: !next.style.minHeight && !observers[1].targets.has(next),
      }
    } finally {
      renderer.reset()
      window.IntersectionObserver = original
    }
  })
  assert.deepEqual(result, { observed: true, untouched: true, disconnected: true, text: 'new', released: true })
})

await check('锚点只补偿顶边上方的估高差，原生补偿时只记录实际高度', async page => {
  const result = await page.evaluate(async () => {
    const { createScrollAnchor } = await import('/src/scrollAnchor.ts')
    const { contentEl } = window.__it
    contentEl.style.overflowAnchor = 'none'
    const block = document.createElement('div')
    const tail = document.createElement('div')
    tail.style.height = '2000px'
    contentEl.append(block, tail)
    function measure(native, top, height) {
      block.style.height = '60px'
      block.style.containIntrinsicSize = ''
      contentEl.scrollTop = top
      const restore = createScrollAnchor(contentEl, native)(block)
      block.style.height = height + 'px'
      restore?.()
      return [contentEl.scrollTop, block.style.containIntrinsicSize, block.style.contentVisibility]
    }
    return [measure(false, 100, 110), measure(false, 100, 30), measure(false, 40, 110), measure(true, 100, 110)]
  })
  assert.deepEqual(result, [[150, 'auto 110px', ''], [70, 'auto 30px', ''], [40, '', ''], [100, 'auto 110px', '']])
})

await check('栏宽变化只重测附近的表格，离开后取消排队的测量并停止观察', async page => {
  const result = await page.evaluate(async () => {
    const { createBlockLayout } = await import('/src/blockLayout.ts')
    const { contentEl } = window.__it
    const layout = createBlockLayout(contentEl, () => Promise.resolve())
    function addTable(top) {
      const block = document.createElement('div')
      block.className = 'block'
      block.style.cssText = 'position:absolute;left:0;width:100%;top:' + top + 'px'
      const wrap = document.createElement('div')
      wrap.className = 'table-wrap'
      const table = document.createElement('table')
      table.style.width = '500px'
      table.insertRow().insertCell().textContent = '单元格'
      wrap.append(table)
      block.append(wrap)
      contentEl.append(block)
      return wrap
    }
    const near = addTable(0)
    const far = addTable(1800)
    const frames = async () => {
      for (let i = 0; i < 4; i++) await new Promise(resolve => requestAnimationFrame(resolve))
    }
    const scrolls = el => el.classList.contains('is-scroll')
    layout.settle('read')
    await frames()
    const wide = scrolls(near)
    contentEl.style.width = '320px'
    await frames()
    const narrow = [scrolls(near), scrolls(far)]
    // 通过根样式变化排队测量，等 MutationObserver 交付后、动画帧之前卸载。
    contentEl.style.width = '640px'
    document.documentElement.style.setProperty('--test-column', '640px')
    await Promise.resolve()
    layout.detach()
    await frames()
    const cancelled = scrolls(near)
    document.documentElement.style.removeProperty('--test-column')
    await frames()
    const inactive = scrolls(near)
    layout.settle('read')
    await frames()
    const remounted = scrolls(near)
    layout.detach()
    return { wide, narrow, cancelled, inactive, remounted }
  })
  assert.deepEqual(result, { wide: false, narrow: [true, false], cancelled: true, inactive: true, remounted: false })
})

await browser.close()
