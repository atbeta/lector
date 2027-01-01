// 使用真实滚动容器和指针捕获。图片、图表和迟到的加载事件都来自本地夹具。
import assert from 'node:assert/strict'
import { launchBrowser, exitSkipped } from './browser.mjs'

const browser = await launchBrowser()
if (!browser) exitSkipped('灯箱缩放', process.argv.includes('--strict'))
const url = process.argv[2] ?? 'http://localhost:5199/'

async function verify(name, check) {
  const page = await browser.newPage({ viewport: { width: 1000, height: 700 } })
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  try {
    await page.goto(url + '?doc=empty')
    await page.waitForSelector('.empty-open')
    await page.evaluate(async () => {
      // 复用入口实际加载的模块，避免 Vite 热更新的时间戳产生第二个灯箱实例。
      const module = performance.getEntriesByType('resource').find(item => new URL(item.name).pathname === '/src/lightbox.ts')
      window.lightbox = await import(module?.name ?? '/src/lightbox.ts')
      window.openDiagram = () => lightbox.showSvgInLightbox(
        '<svg width="100%" style="max-width:10px" viewBox="0 0 10000 7000"></svg>', '示例',
      )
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

await verify('适配与用户倍率分离，滚轮保持指针锚点，平移不带走工具条', async page => {
  const result = await page.evaluate(() => {
    openDiagram()
    const root = document.querySelector('.lb-canvas')
    const svg = root.querySelector('svg')
    const tools = root.querySelector('.lb-tools')
    const snap = () => {
      const { left, top, width, height } = svg.getBoundingClientRect()
      return {
        x: (640 - left) / width, y: (470 - top) / height,
        fit: Math.max(width / root.clientWidth, height / root.clientHeight),
        tools: tools.getBoundingClientRect().top, readout: root.querySelector('.lb-zoom-readout').textContent,
      }
    }
    const before = snap()
    const wheel = init => !root.dispatchEvent(new WheelEvent('wheel', {
      clientX: 640, clientY: 470, bubbles: true, cancelable: true, ...init,
    }))
    const consumed = [wheel({ deltaY: 5 }), wheel({ ctrlKey: true, deltaY: 0 }),
      wheel({ metaKey: true, deltaY: -1 }), wheel({ ctrlKey: true, deltaY: -1 })]
    return { before, consumed, after: snap() }
  })
  assert.deepEqual(result.consumed, [false, false, true, true])
  assert.ok(Math.abs(result.before.fit - 0.88) < 0.002)
  assert.equal(result.before.readout, '100%')
  assert.equal(result.after.readout, '150%')
  assert.equal(result.before.tools, result.after.tools)
  for (const axis of ['x', 'y']) assert.ok(Math.abs(result.before[axis] - result.after[axis]) < 0.002)
  await page.keyboard.press('=')
  await page.setViewportSize({ width: 800, height: 560 })
  await page.waitForFunction(() => {
    const root = document.querySelector('.lb-canvas')
    return Math.abs(root.querySelector('svg').getBoundingClientRect().width / root.clientWidth - 0.88 * 1.75) < 0.005
  }, null, { timeout: 3000 })
  await page.click('.lb-tool--fit')
  assert.deepEqual(await page.locator('.lb-canvas').evaluate(el =>
    [el.dataset.zoomed, el.scrollLeft, el.scrollTop, el.querySelector('.lb-tool--fit').hidden]), ['false', 0, 0, true])
})

await verify('拖出再返回、右键和指针中断不误关，正常点击空白只关闭一次', async page => {
  await page.evaluate(() => {
    openDiagram()
    const root = document.querySelector('.lb-canvas')
    root.addEventListener('pointerdown', e => { window.pointer = e.pointerId })
  })
  const open = () => page.locator('.lightbox').isVisible()
  await page.mouse.click(10, 300, { button: 'right' })
  assert.equal(await open(), true)
  await page.mouse.click(500, 350)
  await page.mouse.move(10, 300)
  await page.mouse.down()
  await page.mouse.move(80, 300)
  await page.mouse.move(10, 300)
  await page.mouse.up()
  assert.equal(await open(), true)
  for (const type of ['pointercancel', 'lostpointercapture', 'blur', 'hide']) {
    await page.mouse.down()
    const states = await page.evaluate(type => {
      const root = document.querySelector('.lb-canvas')
      const state = () => [root.hasPointerCapture(pointer), root.classList.contains('lb-grabbing')]
      const send = (event, id) => root.dispatchEvent(new PointerEvent(event, {
        pointerId: id, clientX: 10, clientY: 300, bubbles: true,
      }))
      send('pointerup', pointer + 1)
      const before = state()
      if (type === 'blur') window.dispatchEvent(new Event('blur'))
      else if (type === 'hide') {
        lightbox.hideLightbox()
        openDiagram()
      } else send(type, pointer)
      return [before, state()]
    }, type)
    assert.deepEqual(states, [[true, true], [false, false]], type)
    await page.mouse.up()
    assert.equal(await open(), true)
  }
  await page.mouse.click(10, 300)
  assert.equal(await open(), false)
})

await verify('换图、清空与销毁分别释放图片请求、尺寸监听和手势', async page => {
  const result = await page.evaluate(async () => {
    const { createZoomView } = await import('/src/zoomView.ts')
    const observers = new Set()
    const Native = window.ResizeObserver
    window.ResizeObserver = class extends Native {
      observe(el) {
        if (el.classList.contains('lb-canvas')) observers.add(this)
        super.observe(el)
      }
      disconnect() {
        observers.delete(this)
        super.disconnect()
      }
    }
    const view = createZoomView({
      onBackgroundClick() {}, labels: { hint: 'hint', zoomIn: 'in', zoomOut: 'out', fit: 'fit' },
    })
    const root = view.root
    document.body.append(root)
    const media = root.querySelector('.lb-media')
    const canvas = document.createElement('canvas')
    canvas.width = 80
    canvas.height = 40
    const png = canvas.toDataURL()
    view.show(png, '旧图')
    const old = media.firstElementChild
    view.showSvg('<svg width="120" height="40"></svg>', '新图')
    const svg = media.firstElementChild
    const width = media.style.width
    Object.defineProperties(old, { naturalWidth: { value: 10 }, naturalHeight: { value: 50 } })
    old.dispatchEvent(new Event('load'))
    old.dispatchEvent(new Event('error'))
    const replaced = [old.hasAttribute('src'), media.style.width === width, svg.getAttribute('viewBox'),
      svg.ariaLabel, Math.round(media.clientWidth / media.clientHeight), observers.size]
    view.showSvg('invalid', '')
    const invalid = media.childElementCount
    view.show(png, '位图')
    const img = media.firstElementChild
    await new Promise((resolve, reject) => { img.onload = resolve; img.onerror = reject })
    root.querySelector('.lb-tool:last-child').click()
    const loaded = [img.alt, media.clientWidth / media.clientHeight, root.querySelector('.lb-zoom-readout').textContent]
    view.clear()
    const cleared = [img.hasAttribute('src'), media.childElementCount, observers.size, view.zoomed()]
    view.show(png, '再次打开')
    view.dispose()
    view.dispose()
    view.showSvg('<svg viewBox="0 0 1 1"></svg>', '迟到')
    view.zoomBy(1)
    const wheel = new WheelEvent('wheel', { ctrlKey: true, deltaY: 1, cancelable: true })
    root.dispatchEvent(wheel)
    return { replaced, invalid, loaded, cleared,
      disposed: [root.isConnected, media.childElementCount, observers.size, view.zoomed(), wheel.defaultPrevented] }
  })
  assert.deepEqual(result.replaced, [false, true, '0 0 120 40', '新图', 3, 1])
  assert.equal(result.invalid, 0)
  assert.equal(result.loaded[0], '位图')
  assert.ok(Math.abs(result.loaded[1] - 2) < 0.01)
  assert.equal(result.loaded[2], '125%')
  assert.deepEqual(result.cleared, [false, 0, 0, false])
  assert.deepEqual(result.disposed, [false, 0, 0, false, false])
})

await verify('图片解码前可调整倍率，缩放限位和文案刷新不重置视口', async page => {
  const result = await page.evaluate(async () => {
    const { createZoomView } = await import('/src/zoomView.ts')
    const labels = { hint: 'hint', zoomIn: 'in', zoomOut: 'out', fit: 'fit' }
    const view = createZoomView({ onBackgroundClick() {}, labels })
    const { root } = view
    document.body.append(root)
    const canvas = document.createElement('canvas')
    canvas.width = 100
    canvas.height = 70
    view.show(canvas.toDataURL(), '位图')
    view.zoomBy(4)
    const img = root.querySelector('.lb-img')
    await img.decode()
    await new Promise(resolve => requestAnimationFrame(resolve))
    const read = () => root.querySelector('.lb-zoom-readout').textContent
    const loaded = [read(), Math.abs(img.clientWidth - root.clientWidth * 0.88 * 2) <= 1]
    root.scrollLeft = 300
    root.scrollTop = 250
    const center = () => {
      const { left, top, width, height } = img.getBoundingClientRect()
      return [(root.clientWidth / 2 - left) / width, (root.clientHeight / 2 - top) / height]
    }
    const before = center()
    view.zoomBy(100)
    view.relabel({ ...labels, fit: '适配', hint: '提示' })
    const after = center()
    const limited = [read(), root.querySelector('.lb-tool--fit').ariaLabel,
      root.querySelector('.lb-zoom-hint').textContent]
    view.zoomBy(-100)
    const min = read()
    view.reset()
    const reset = [read(), view.zoomed()]
    view.dispose()
    return { loaded, before, after, limited, min, reset }
  })
  assert.deepEqual(result.loaded, ['200%', true])
  result.before.forEach((value, axis) => assert.ok(Math.abs(value - result.after[axis]) < 0.002))
  assert.deepEqual(result.limited, ['800%', '适配', '提示'])
  assert.equal(result.min, '25%')
  assert.deepEqual(result.reset, ['100%', false])
})

await verify('灯箱重挂隔离旧回调，快捷键和右键拦截随卸载释放', async page => {
  const result = await page.evaluate(() => {
    const first = lightbox.mountLightbox()
    const stale = document.querySelector('.lightbox-close')
    first()
    const second = lightbox.mountLightbox()
    const dispose = lightbox.mountLightbox()
    const origin = document.querySelector('.empty-open')
    origin.focus()
    openDiagram()
    stale.click()
    first()
    second()
    const root = document.querySelector('.lb-canvas')
    const menu = () => !root.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
    const key = key => !document.dispatchEvent(new KeyboardEvent('keydown', { key, cancelable: true }))
    const active = [menu(), key('+'), root.querySelector('.lb-zoom-readout').textContent, key('0'), root.dataset.zoomed]
    dispose()
    return { active, after: [menu(), key('+'), document.activeElement === origin,
      document.documentElement.classList.contains('lightbox-open'), !!document.querySelector('.lightbox')] }
  })
  assert.deepEqual(result.active, [true, true, '125%', true, 'false'])
  assert.deepEqual(result.after, [false, false, true, false, false])
})

await browser.close()
