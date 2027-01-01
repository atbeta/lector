// 控件回归。真实鼠标走浏览器捕获，额外指针和失焦用定向事件覆盖。
import assert from 'node:assert/strict'
import { launchBrowser, exitSkipped } from './browser.mjs'

const browser = await launchBrowser()
if (!browser) exitSkipped('自绘控件', process.argv.includes('--strict'))
const url = process.argv[2] ?? 'http://localhost:5199/'

async function verify(name, check, options = {}) {
  const page = await browser.newPage({ locale: 'zh-CN', ...options })
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  try {
    await page.goto(url + '?doc=empty')
    await page.waitForSelector('.empty-new')
    await page.evaluate(async () => {
      const load = path => import(performance.getEntriesByType('resource')
        .find(entry => new URL(entry.name).pathname === path).name)
      window.ui = await load('/src/ui.ts')
      window.settings = await load('/src/settings.ts')
      window.appearance = await load('/src/appearancePop.ts')
      window.owner = new AbortController()
      window.changes = []
      window.key = (el, key, init = {}) => el.dispatchEvent(new KeyboardEvent('keydown', {
        key, bubbles: true, cancelable: true, ...init,
      }))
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

await verify('分段选择同步不回写，指示器随尺寸移动，释放后旧按钮和观察器失效', async page => {
  const state = await page.evaluate(async () => {
    const frame = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    const control = ui.Segmented('a', [{ v: 'a', label: 'A' }, { v: 'b', label: 'B' }],
      value => changes.push(value), owner.signal)
    const { root } = control
    document.body.append(root)
    const [a, b] = root.querySelectorAll('button')
    const indicator = root.querySelector('.seg-indicator')
    control.set('b')
    a.style.width = '115px'
    await frame()
    const aligned = parseFloat(indicator.style.left) === b.offsetLeft &&
      parseFloat(indicator.style.width) === b.offsetWidth
    a.click()
    owner.abort()
    const width = indicator.style.width
    a.style.width = '160px'
    control.set('b')
    b.click()
    await frame()
    return [changes, aligned, width === indicator.style.width, a.ariaPressed, b.ariaPressed, a.type]
  })
  assert.deepEqual(state, [['a'], true, true, 'true', 'false', 'button'])
})

await verify('禁用开关仍接受同步，键盘不重复触发，释放后不再切换', async page => {
  const state = await page.evaluate(() => {
    const box = ui.Switch(false, value => changes.push(value), { disabled: true, signal: owner.signal })
    box.set(true)
    box.click()
    key(box, ' ')
    const locked = [box.ariaDisabled, box.ariaChecked]
    box.setDisabled(false)
    key(box, 'Enter')
    key(box, 'Enter', { repeat: true })
    key(box, ' ', { isComposing: true })
    key(box, ' ')
    box.click()
    owner.abort()
    box.click()
    key(box, 'Enter')
    return [locked, changes, box.ariaChecked, box.querySelector('.switch-track').classList.contains('on')]
  })
  assert.deepEqual(state, [['true', 'true'], [false, true, false], 'false', false])
})

await verify('滑块保留旧值，按相邻档步进，动态复位点与读数同步，同档不重复提交', async page => {
  const state = await page.evaluate(() => {
    const { root, readout, set, setHome } = ui.Slider(120, 70, 150, 10,
      value => changes.push(value), n => n + '%',
      { stops: settings.UI_ZOOM_STEPS, home: 100, resetTip: 'reset', signal: owner.signal })
    const initial = readout.textContent
    key(root, 'ArrowRight')
    key(root, 'ArrowUp')
    key(root, 'ArrowUp')
    key(root, 'Home')
    setHome(110)
    root.dispatchEvent(new MouseEvent('dblclick'))
    set(125)
    setHome(undefined)
    const ignored = key(root, 'Home')
    owner.abort()
    key(root, 'ArrowDown')
    set(90)
    return [initial, changes, ignored, readout.textContent, root.ariaValueNow, root.ariaValueText,
      root.title, root.querySelector('.slider-home').hidden]
  })
  assert.deepEqual(state, ['120%', [125, 150, 100, 110], true, '125%', '125', '125%', '', true])
})

async function mountTrack(page) {
  await page.evaluate(() => {
    window.slider = ui.Slider(0, 0, 100, 1, value => changes.push(value), String, { home: 50, signal: owner.signal })
    slider.root.style.cssText = 'position:fixed;top:80px;left:100px;width:400px;z-index:9999'
    document.body.append(slider.root)
    window.track = slider.root.querySelector('.slider-track')
    track.addEventListener('pointerdown', event => { window.id = event.pointerId })
  })
}

async function setupTrack(page) {
  await mountTrack(page)
  await page.mouse.move(200, 88)
  await page.mouse.down()
}

await verify('触摸点按只提交一次，抬起后恢复程序同步，右键不启动拖动', async page => {
  await mountTrack(page)
  await page.touchscreen.tap(400, 88)
  await page.mouse.click(200, 88, { button: 'right' })
  const state = await page.evaluate(() => {
    slider.set(60)
    return [changes, slider.readout.textContent, track.hasPointerCapture(id)]
  })
  assert.deepEqual(state, [[75], '60', false])
}, { hasTouch: true })

await verify('鼠标在轨道外继续拖动，其他指针和外部同步不能抢占，双击只复位一次', async page => {
  await setupTrack(page)
  const start = await page.evaluate(() => {
    const send = type => track.dispatchEvent(new PointerEvent(type, { pointerId: id + 1, screenX: 3000 }))
    send('pointermove')
    send('pointerup')
    slider.set(10)
    return [track.hasPointerCapture(id), slider.readout.textContent, changes]
  })
  assert.deepEqual(start, [true, '25', [25]])
  await page.mouse.move(650, 150)
  await page.mouse.up()
  await page.mouse.dblclick(400, 88)
  assert.deepEqual(await page.evaluate(() => [changes, track.hasPointerCapture(id)]), [[25, 100, 75, 50], false])
})

await verify('取消、丢失捕获、失焦和卸载都释放拖动，迟到的移动不能修改读数', async page => {
  await setupTrack(page)
  for (const reason of ['pointercancel', 'lostpointercapture', 'blur', 'abort']) {
    if (reason !== 'pointercancel') await page.mouse.down()
    const result = await page.evaluate(reason => {
      const captured = track.hasPointerCapture(id)
      if (reason === 'blur') window.dispatchEvent(new Event('blur'))
      else if (reason === 'abort') owner.abort()
      else track.dispatchEvent(new PointerEvent(reason, { pointerId: id }))
      slider.set(20)
      track.dispatchEvent(new PointerEvent('pointermove', { pointerId: id, screenX: 3000 }))
      return [captured, track.hasPointerCapture(id), slider.readout.textContent]
    }, reason)
    await page.mouse.up()
    assert.deepEqual(result, [true, false, reason === 'abort' ? '25' : '20'])
  }
})

await verify('外观浮层换主题只替换画廊，旧卡片、旧分段按钮与已关闭的滑块不能写设置', async page => {
  const result = await page.evaluate(() => {
    const trigger = document.getElementById('appearance-btn')
    appearance.openAppearancePop(trigger, owner.signal)
    const pop = document.querySelector('.appearance-pop')
    const slider = pop.querySelector('.slider')
    const card = pop.querySelector('.theme-preview[aria-pressed="false"]')
    const mode = pop.querySelector('.seg-item[data-v="dark"]')
    key(slider, 'ArrowRight')
    const before = settings.getSettings()
    const replaced = !card.isConnected && !mode.isConnected && slider.isConnected
    card.click()
    mode.click()
    const current = pop.querySelector('.seg-item[data-v="dark"]')
    const stale = JSON.stringify(settings.getSettings()) === JSON.stringify(before)
    current.click()
    const selected = pop.querySelector('.seg-item.active').dataset.v
    owner.abort()
    key(slider, 'ArrowRight')
    return [replaced, stale, selected, pop.isConnected, trigger.ariaExpanded,
      before.readingWidth === settings.getSettings().readingWidth]
  })
  assert.deepEqual(result, [true, true, 'dark', false, 'false', true])
})

await verify('设置关闭后旧分段、开关和滑块均冻结，重开后只响应新控件', async page => {
  const result = await page.evaluate(() => {
    const open = () => document.getElementById('settings-btn').click()
    open()
    const panel = document.querySelector('.settings-card')
    const mode = panel.querySelector('.seg-item[data-v="dark"]')
    const toggle = panel.querySelector('.switch')
    const slider = panel.querySelector('.settings-group[data-section=appearance] .slider')
    const values = () => [mode.ariaPressed, toggle.ariaChecked, slider.ariaValueNow]
    const initial = values()
    panel.querySelector('.settings-footer .btn-primary').click()
    open()
    mode.click()
    toggle.click()
    key(slider, 'ArrowRight')
    const unchanged = values().every((value, i) => value === initial[i])
    const current = document.querySelector('.settings-card .settings-group[data-section=appearance] .slider')
    const before = Number(current.ariaValueNow)
    key(current, 'ArrowRight')
    return [panel.isConnected, unchanged, Number(current.ariaValueNow) - before]
  })
  assert.deepEqual(result, [false, true, 10])
})

await verify('外观画廊连续重绘只观察当前分段，关闭后移除所有观察', async page => {
  const counts = await page.evaluate(() => {
    const active = new Set()
    window.ResizeObserver = class extends ResizeObserver {
      observe(target, options) {
        if (target.classList.contains('segmented')) active.add(this)
        super.observe(target, options)
      }
      disconnect() {
        active.delete(this)
        super.disconnect()
      }
    }
    const counts = []
    for (let i = 0; i < 3; i++) {
      appearance.openAppearancePop(document.getElementById('appearance-btn'))
      for (const readingWidth of [800, 816, 832]) {
        settings.setSettings({ ...settings.getSettings(), readingWidth }, false)
      }
      counts.push(active.size)
      appearance.closeAppearancePop()
      counts.push(active.size)
    }
    return counts
  })
  assert.deepEqual(counts, [1, 0, 1, 0, 1, 0])
})

await browser.close()
