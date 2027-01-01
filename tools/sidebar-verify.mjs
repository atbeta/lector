// 真实网格和指针捕获，验证偏好落盘时机、过渡和挂载边界。
import assert from 'node:assert/strict'
import { launchBrowser, exitSkipped } from './browser.mjs'

const browser = await launchBrowser()
if (!browser) exitSkipped('侧栏', process.argv.includes('--strict'))
const url = process.argv[2] ?? 'http://localhost:5199/'

async function verify(name, check, { width = 1200, readingWidth = 800, open, savedWidth } = {}) {
  const page = await browser.newPage({ viewport: { width, height: 720 }, locale: 'zh-CN' })
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  try {
    await page.addInitScript(({ open, readingWidth, savedWidth }) => {
      localStorage.setItem('lector-settings', JSON.stringify({ readingWidth, language: 'zh-CN' }))
      if (open) localStorage.setItem('lector-sidebar', open)
      if (savedWidth) localStorage.setItem('lector-sidebar-w', savedWidth)
      const write = Storage.prototype.setItem
      window.widthWrites = []
      Storage.prototype.setItem = function (key, value) {
        if (key === 'lector-sidebar-w') window.widthWrites.push(value)
        return write.call(this, key, value)
      }
    }, { open, readingWidth, savedWidth })
    await page.goto(url)
    await page.waitForSelector('#content .block')
    await page.waitForFunction(() => !document.documentElement.classList.contains('sidebar-boot'))
    await page.evaluate(async () => {
      // 复用热更新后页面实际载入的模块。
      const module = performance.getEntriesByType('resource').find(item => new URL(item.name).pathname === '/src/sidebar.ts')
      window.createSidebar = (await import(module?.name ?? '/src/sidebar.ts')).createSidebar
      window.root = document.documentElement
      window.grip = () => document.querySelector('.sidebar-grip')
      window.widths = () => [
        root.style.getPropertyValue('--sidebar-w'), grip().ariaValueNow,
        localStorage.getItem('lector-sidebar-w'), root.classList.contains('sidebar-resizing'),
      ]
      window.visible = () => [
        root.classList.contains('sidebar-docked'), document.querySelector('#outline-btn').ariaPressed,
        document.querySelector('#sidebar').ariaHidden, document.querySelector('#sidebar').inert,
      ]
      document.addEventListener('pointerdown', event => { window.pointer = event.pointerId }, true)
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

const opened = [true, 'true', 'false', false]
const closed = [false, 'false', 'true', true]

async function drag(page, dx) {
  const box = await page.locator('.sidebar-grip').boundingBox()
  assert.ok(box)
  const x = Math.floor(box.x + box.width / 2)
  const y = Math.floor(box.y + box.height / 2)
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + dx, y, { steps: 3 })
}

await verify('启动采用实际正文列宽，普通窗口缩放不改变开合选择', async page => {
  assert.deepEqual(await page.evaluate(() => visible()), closed)
  await page.setViewportSize({ width: 1550, height: 720 })
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  assert.deepEqual(await page.evaluate(() => visible()), closed)
  assert.equal(await page.evaluate(() => localStorage.getItem('lector-sidebar')), null)
  await page.click('#outline-btn')
  assert.deepEqual(await page.evaluate(() => visible()), opened)
  assert.equal(await page.evaluate(() => localStorage.getItem('lector-sidebar')), 'open')
}, { readingWidth: 1000 })

await verify('窄窗临时收起不改偏好，手动打开后可用方向键和双击调整宽度', async page => {
  assert.deepEqual(await page.evaluate(() => visible()), closed)
  assert.equal(await page.evaluate(() => localStorage.getItem('lector-sidebar')), 'open')
  await page.setViewportSize({ width: 1200, height: 720 })
  await page.waitForFunction(() => visible()[0])
  assert.ok(await page.locator('#sidebar .outline-row').count(), '恢复停靠后应显示当前文档大纲')
  assert.deepEqual(await page.evaluate(() => visible()), opened)
  await page.setViewportSize({ width: 900, height: 720 })
  await page.waitForFunction(() => !visible()[0])
  await page.click('#outline-btn')
  assert.deepEqual(await page.evaluate(() => visible()), opened)
  const grip = page.locator('.sidebar-grip')
  assert.deepEqual(await page.evaluate(() => widths()), ['416px', '416', '416', false])
  await grip.press('ArrowRight')
  await grip.press('ArrowRight')
  assert.deepEqual(await page.evaluate(() => widths()), ['420px', '420', '420', false])
  await grip.press('ArrowLeft')
  assert.deepEqual(await page.evaluate(() => widths()), ['404px', '404', '404', false])
  const labels = await page.evaluate(async () => {
    const { getSettings, setSettings } = await import('/src/settings.ts')
    const el = grip()
    setSettings({ ...getSettings(), language: 'en' }, false)
    return [el === grip(), el.ariaLabel, el.dataset.tip, document.querySelector('#sidebar').ariaLabel]
  })
  assert.deepEqual(labels, [true, 'Drag to resize (double-click to reset)', 'Drag to resize (double-click to reset)', 'Outline'])
  await grip.dblclick()
  assert.deepEqual(await page.evaluate(() => widths()), ['288px', '288', '288', false])
  assert.deepEqual(await page.evaluate(() => widthWrites), ['420', '404', '288'])
}, { width: 900, open: 'open', savedWidth: '416' })

await verify('拖动只预览，其他指针不能提交，抬起一次保存并在重开时恢复', async page => {
  await drag(page, 70)
  const preview = await page.evaluate(() => {
    for (const type of ['pointermove', 'pointerup', 'pointercancel', 'lostpointercapture']) {
      grip().dispatchEvent(new PointerEvent(type, { pointerId: pointer + 1, clientX: 10 }))
    }
    return [widths(), widthWrites, document.querySelector('#sidebar').getBoundingClientRect().width]
  })
  assert.deepEqual(preview, [['358px', '358', null, true], [], 358])
  await page.mouse.up()
  assert.deepEqual(await page.evaluate(() => widths()), ['358px', '358', '358', false])
  assert.deepEqual(await page.evaluate(() => widthWrites), ['358'])
  assert.deepEqual(await page.evaluate(() => {
    const next = createSidebar()
    return [next.mode(), widths(), widthWrites]
  }), ['hidden', ['358px', '358', '358', false], ['358']])
})

await verify('取消、捕获丢失、失焦和中途收起均回滚，非主键不启动拖拽', async page => {
  await page.locator('.sidebar-grip').click({ button: 'right' })
  await page.keyboard.press('Escape')
  for (const reason of ['pointercancel', 'lostpointercapture', 'blur', 'close']) {
    await drag(page, -150)
    assert.deepEqual(await page.evaluate(() => widths()), ['200px', '200', '300', true])
    const state = await page.evaluate(reason => {
      if (reason === 'blur') window.dispatchEvent(new Event('blur'))
      else if (reason === 'close') document.querySelector('#outline-btn').click()
      else grip().dispatchEvent(new PointerEvent(reason, { pointerId: pointer }))
      return [widths(), grip().hasPointerCapture(pointer)]
    }, reason)
    assert.deepEqual(state, [['300px', '300', '300', false], false], reason)
    await page.mouse.up()
    // 等轨道回到原宽再抓下一次拖拽的起点。
    if (reason !== 'close') await page.waitForFunction(() => document.querySelector('#sidebar').offsetWidth === 300)
  }
  assert.deepEqual(await page.evaluate(() => widthWrites), [])
  assert.deepEqual(await page.evaluate(() => visible()), closed)
}, { open: 'open', savedWidth: '300' })

await verify('快速重开取消退场，连续同步不延长隐藏，手动选择优先于设置回执', async page => {
  const result = await page.evaluate(async () => {
    const toggles = []
    const sidebar = createSidebar({ onToggle: open => toggles.push(open) })
    sidebar.setOpen(false)
    const exiting = [sidebar.el.hidden, sidebar.el.inert, sidebar.el.ariaHidden]
    sidebar.setOpen(true)
    root.style.setProperty('--reading-max-w', '1600px')
    sidebar.refreshDefault()
    await new Promise(resolve => setTimeout(resolve, 310))
    const reopened = [sidebar.el.hidden, sidebar.el.inert, sidebar.mode()]
    sidebar.setOpen(false)
    sidebar.setOpen(false)
    const timer = setInterval(sidebar.sync, 40)
    await new Promise(resolve => setTimeout(resolve, 320))
    clearInterval(timer)
    return { exiting, reopened, hidden: sidebar.el.hidden, toggles, saved: localStorage.getItem('lector-sidebar') }
  })
  assert.deepEqual(result, {
    exiting: [false, true, 'true'], reopened: [false, false, 'docked'], hidden: true,
    toggles: [true, false, true, false], saved: 'closed',
  })
})

await verify('重挂和卸载中断拖动，迟到的清理不影响新实例，已取消的挂载无副作用', async page => {
  await page.evaluate(() => {
    window.owner = new AbortController()
    window.first = createSidebar({ signal: owner.signal })
  })
  await drag(page, 60)
  const state = await page.evaluate(() => {
    const old = grip()
    const second = createSidebar()
    owner.abort()
    first.toggle()
    first.sync()
    old.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }))
    const skipped = createSidebar({ signal: owner.signal, onToggle() { throw new Error('aborted') } })
    const current = [skipped.el.isConnected, second.el.isConnected, document.querySelectorAll('#sidebar').length,
      widths(), widthWrites.slice(), old.hasPointerCapture(pointer)]
    second.dispose()
    second.dispose()
    root.style.setProperty('--sidebar-w', '333px')
    const stop = new AbortController()
    createSidebar({ signal: stop.signal, onToggle() { stop.abort() } })
    return { current, remaining: [!!document.querySelector('#sidebar'), root.style.getPropertyValue('--sidebar-w'),
      root.classList.contains('sidebar-docked'), root.classList.contains('sidebar-boot'), widthWrites] }
  })
  await page.mouse.up()
  assert.deepEqual(state, {
    current: [false, true, 1, ['288px', '288', null, false], [], false],
    remaining: [false, '333px', false, false, []],
  })
})

await browser.close()
