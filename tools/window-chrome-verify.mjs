// 在真实顶栏上测量几何与滚动。原生动作由可控的窗口桥接替身接收，不操作系统窗口。
import assert from 'node:assert/strict'
import { launchBrowser, exitSkipped } from './browser.mjs'

const browser = await launchBrowser()
if (!browser) exitSkipped('窗口外框', process.argv.includes('--strict'))
const url = process.argv[2] ?? 'http://localhost:5199/'

async function verify(name, check, userAgent = 'Macintosh') {
  const page = await browser.newPage({ viewport: { width: 1300, height: 720 }, locale: 'en', userAgent })
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  try {
    await page.goto(url + '?doc=long')
    await page.waitForSelector('#content .block')
    await page.evaluate(async () => {
      const module = performance.getEntriesByType('resource').find(item => new URL(item.name).pathname === '/src/chrome.ts')
      window.frameUI = await import(module?.name ?? '/src/chrome.ts')
      window.bar = document.getElementById('titlebar')
      window.bodyView = document.getElementById('content')
      window.frames = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
      await frames()
    })
    await check(page)
    assert.deepEqual(errors, [])
    console.log('PASS', name)
  } catch (error) {
    console.error('FAIL', name, error)
    process.exitCode = 1
  } finally {
    await page.close()
  }
}

await verify('Windows 预览禁用窗口动作，切换语言保留按钮和提示', async page => {
  const state = await page.evaluate(async () => {
    const controls = frameUI.mountWindowControls()
    const buttons = [...bar.querySelectorAll('.win-btn')]
    const { applyLanguage } = await import('/src/i18n.ts')
    applyLanguage('zh-CN')
    controls.relabel()
    return [document.documentElement.dataset.shell, buttons.map(el =>
      [el.isConnected, el.disabled, el.tabIndex, el.ariaLabel, el.title.startsWith(el.ariaLabel)])]
  })
  assert.deepEqual(state, ['windows', ['最小化', '最大化', '关闭'].map(label => [true, true, -1, label, true])])
}, 'Windows NT 10.0')

await verify('壳命令读取最新绑定，旧按钮、悬停回执和重复卸载不能影响新实例', async page => {
  const state = await page.evaluate(async () => {
    const calls = []
    let handlers, hover, finish
    const first = frameUI.mountWindowControls({
      detectEnv: () => 'shell',
      bindWindowControls(actions) {
        handlers = actions
        return () => calls.push('unbind')
      },
      onMaximizeHover(handle) {
        hover = handle
        return new Promise(resolve => { finish = resolve })
      },
    })
    const buttons = [...bar.querySelectorAll('.win-btn')]
    const max = buttons[1]
    handlers.onMinimize = () => calls.push('min')
    handlers.onToggleMaximize = () => calls.push('toggle')
    handlers.onClose = () => calls.push('close')
    buttons.forEach(button => button.click())
    const double = el => el.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    double(bar)
    double(bar.querySelector('#open-btn svg'))
    double(max)
    handlers.onMaximizedChange(true)
    hover(true)
    first.relabel()
    const active = [max.ariaLabel, max.classList.contains('snap-hover'), max.disabled]
    const next = frameUI.mountWindowControls()
    first.dispose()
    first.dispose()
    finish(() => calls.push('unhover'))
    await Promise.resolve()
    await Promise.resolve()
    handlers.onMaximizedChange(false)
    hover(false)
    first.relabel()
    buttons.forEach(button => button.click())
    double(bar)
    const stale = [max.isConnected, max.ariaLabel, max.classList.contains('snap-hover')]
    const current = [...bar.querySelectorAll('.win-btn')].map(button => button.disabled)
    next.dispose()
    return { calls, active, stale, current, left: bar.querySelectorAll('.win-btn').length }
  })
  assert.deepEqual(state, {
    calls: ['min', 'toggle', 'close', 'toggle', 'unbind', 'unhover'],
    active: ['Restore', true, false], stale: [false, 'Restore', true], current: [true, true, true], left: 0,
  })
}, 'Windows NT 10.0')

await verify('原生红绿灯不创建自绘控件，真实按钮宽度变化会重算可用标题宽度', async page => {
  const state = await page.evaluate(async () => {
    const vars = () => ['--titlebar-clamp-left', '--titlebar-clamp-right', '--titlebar-title-max']
      .map(name => parseFloat(bar.style.getPropertyValue(name)))
    const actions = bar.querySelector('.titlebar-actions')
    const [left, right, max] = vars()
    const first = bodyView.querySelector('.block:not(.gap)')
    const block = first.getBoundingClientRect()
    const width = actions.getBoundingClientRect().width
    // ResizeObserver 在布局后通知，实际测量还要再等一帧。
    const waitForLayout = async ready => {
      const deadline = performance.now() + 2000
      while (!ready() && performance.now() < deadline) await frames()
    }
    actions.style.width = width + 40 + 'px'
    await waitForLayout(() => vars()[2] !== max)
    const reduced = vars()[2]
    document.documentElement.style.setProperty('--sidebar-w', '360px')
    await waitForLayout(() => vars()[0] === left + 36)
    return {
      platform: document.documentElement.dataset.shell, controls: bar.querySelectorAll('.win-btn').length,
      edges: [left === Math.round(block.left), right === innerWidth - Math.round(block.right)],
      reduced: max - reduced, shifted: vars()[0] - left, aligned: vars()[0] === Math.round(first.getBoundingClientRect().left),
    }
  })
  assert.deepEqual(state, { platform: 'macos', controls: 0, edges: [true, true], reduced: 80, shifted: 36, aligned: true })
})

await verify('无正文块时使用容器内边距，操作区移除后清除旧的宽度限制', async page => {
  const state = await page.evaluate(() => {
    const value = name => bar.style.getPropertyValue('--titlebar-' + name)
    const initial = !!value('title-max') && !!value('actions-w')
    bodyView.replaceChildren()
    bodyView.style.paddingInline = '45px 37px'
    bar.querySelector('.titlebar-actions').remove()
    frameUI.syncTitlebarInset()
    const { left, right } = bodyView.getBoundingClientRect()
    return [initial, value('title-max'), value('actions-w'),
      parseFloat(value('clamp-left')) - Math.round(left),
      parseFloat(value('clamp-right')) - (innerWidth - Math.round(right))]
  })
  assert.deepEqual(state, [true, '', '', 45, 37])
})

await verify('多次布局通知只量一次，滚动提示不触发测量，释放时取消待执行帧', async page => {
  const state = await page.evaluate(async () => {
    const old = frameUI.mountTitlebarInset()
    const dispose = frameUI.mountTitlebarInset()
    old()
    await frames()
    await frames()
    const block = bodyView.querySelector('.block:not(.gap)')
    const rect = block.getBoundingClientRect.bind(block)
    let reads = 0
    block.getBoundingClientRect = () => { reads++; return rect() }
    const changed = () => window.dispatchEvent(new Event('lector:doc-changed'))
    document.documentElement.classList.add('is-scrolling')
    await frames()
    const idle = reads
    changed()
    changed()
    changed()
    await frames()
    const batch = reads
    changed()
    dispose()
    dispose()
    changed()
    await frames()
    return [idle, batch, reads, bar.style.getPropertyValue('--titlebar-clamp-left'),
      document.documentElement.style.getPropertyValue('--band-inset')]
  })
  assert.deepEqual(state, [0, 1, 1, '', ''])
})

await verify('正文和整篇编辑器切换后只按当前滚动层显示顶栏分隔影', async page => {
  const state = await page.evaluate(async () => {
    const shadow = () => bar.classList.contains('scrolled')
    const values = []
    bodyView.scrollTop = 4
    await frames()
    values.push(shadow())
    bodyView.scrollTop = 100
    await frames()
    values.push(shadow())
    document.querySelector('.mode-opt[data-mode="source"]').click()
    await frames()
    values.push(shadow())
    const scroller = bodyView.querySelector('.source-doc-host .cm-scroller')
    scroller.scrollTop = 150
    await frames()
    values.push(shadow())
    bodyView.dispatchEvent(new Event('scroll'))
    await frames()
    values.push(shadow())
    document.querySelector('.mode-opt[data-mode="read"]').click()
    await frames()
    scroller.dispatchEvent(new Event('scroll'))
    await frames()
    values.push(shadow())
    return values
  })
  assert.deepEqual(state, [false, true, false, true, true, false])
})

await verify('同帧切换滚动层丢弃旧位置，释放后不再刷新顶栏', async page => {
  const state = await page.evaluate(async () => {
    let active = bodyView
    const stop = frameUI.mountHeaderScrollState(() => active)
    bodyView.scrollTop = 100
    bodyView.dispatchEvent(new Event('scroll'))
    active = null
    await frames()
    const stale = bar.classList.contains('scrolled')
    active = bodyView
    window.dispatchEvent(new Event('lector:doc-changed'))
    const current = bar.classList.contains('scrolled')
    bodyView.dispatchEvent(new Event('scroll'))
    stop()
    window.dispatchEvent(new Event('lector:doc-changed'))
    await frames()
    return [stale, current, bar.classList.contains('scrolled')]
  })
  assert.deepEqual(state, [false, true, false])
})

await browser.close()
