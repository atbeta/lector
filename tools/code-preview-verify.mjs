// 真实浏览器中的代码卡、图表生命周期与导出交互。外部写入只使用合成图表。
import assert from 'node:assert/strict'
import { launchBrowser, exitSkipped } from './browser.mjs'
import { mountControllers } from './controller-fixture.mjs'

const browser = await launchBrowser()
if (!browser) exitSkipped('代码预览', process.argv.includes('--strict'))
const url = process.argv[2] ?? 'http://localhost:5199/'

async function check(name, test) {
  const page = await browser.newPage()
  page.setDefaultTimeout(12000)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  try {
    await page.goto(url + '?doc=empty')
    await page.waitForSelector('.empty-open')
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

await check('折行在存储不可写时仍同步，复制只在写入成功后显示对勾', async page => {
  const result = await page.evaluate(async () => {
    const { createCodePreviews } = await import('/src/codePreview.ts')
    const cards = createCodePreviews(() => 'read')
    const blocks = []
    for (let i = 0; i < 2; i++) {
      const block = document.createElement('div')
      block.innerHTML = '<pre><span class="ln-gutter">1</span><code class="language-js">let x = 1</code></pre>'
      document.body.appendChild(block)
      cards.decorate(block, block)
      cards.decorate(block, block)
      blocks.push(block)
    }
    const [first, second] = blocks
    Storage.prototype.setItem = () => { throw new Error('unavailable') }
    const wrap = first.querySelector('.code-wrap-toggle')
    wrap.click()
    const pressed = blocks.map(block => block.querySelector('.code-wrap-toggle').getAttribute('aria-pressed'))
    wrap.click()
    const off = !document.documentElement.classList.contains('code-wrap')
    const copy = second.querySelector('.code-copy')
    const writes = []
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: text => new Promise((resolve, reject) => writes.push({ text, resolve, reject })) },
    })
    document.execCommand = () => false
    const tick = () => new Promise(resolve => setTimeout(resolve, 0))
    const copied = () => copy.dataset.copied === 'true'
    copy.click()
    const pending = copied()
    writes[0].reject(new Error('unavailable'))
    await tick()
    const failed = copied()
    copy.click()
    writes[1].resolve()
    await tick()
    const success = copied()
    copy.click()
    cards.reset()
    writes[2].resolve()
    await tick()
    copy.click()
    return {
      pressed, off, pending, failed, success, late: copied(),
      writes: writes.map(w => w.text), bars: first.querySelectorAll('.code-bar').length,
    }
  })
  assert.deepEqual(result, {
    pressed: ['true', 'true'], off: true, pending: false, failed: false, success: true, late: false,
    writes: Array(3).fill('let x = 1'), bars: 1,
  })
})

await check('图卡切档复用 SVG，注销导出菜单，原位导出完整 SVG 文件', async page => {
  await page.evaluate(async () => {
    const { getSettings, setSettings } = await import('/src/settings.ts')
    setSettings({ ...getSettings(), mermaidConfig: '{"themeVariables":{"fontFamily":"monospace"}}' }, false)
  })
  await page.evaluate(mountControllers)
  await page.evaluate(() => {
    const { files, contentEl } = window.__it
    contentEl.id = 'code-test'
    contentEl.style.cssText = 'position:fixed;inset:120px auto auto 90px;width:640px;overflow:auto;z-index:10'
    files.loadSession('/review/diagram.md', '~~~mermaid\nflowchart LR\n  A --> B\n~~~')
  })
  const card = page.locator('#code-test .code-card')
  const svg = await card.locator('.mermaid-svg svg').elementHandle()
  assert.equal(await card.locator('.code-wrap-toggle').count(), 0)
  const button = card.locator('.mermaid-export')
  await button.click()
  assert.equal(await page.locator('.context-item').count(), 4)
  await page.evaluate(() => window.__it.setMode('source'))
  assert.equal(await page.locator('.context-menu').count(), 0)
  await page.evaluate(() => window.__it.setMode('read'))
  assert.ok(await svg.evaluate(el => el.isConnected))
  await button.click()
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('.context-item').nth(1).click(),
  ])
  assert.equal(download.suggestedFilename(), 'diagram.svg')
  const stream = await download.createReadStream()
  const chunks = []
  for await (const chunk of stream) chunks.push(chunk)
  const text = Buffer.concat(chunks).toString('utf8')
  assert.match(text, /<svg\b/)
  assert.match(text, /lector-export-font/)
  assert.doesNotMatch(text, /<foreignObject\b/i)
  await download.delete()
  // 独立 SVG 里的样式有可能覆盖 Mermaid 用来测字的字体，只搜字符串发现不了。
  await page.goto('data:image/svg+xml;base64,' + Buffer.from(text).toString('base64'))
  const font = await page.locator('svg text').first().evaluate(el => getComputedStyle(el).fontFamily)
  assert.match(font, /^monospace, .*PingFang SC/)
})

await check('栏宽防抖以实际绘制宽度为准，暂停后旧计时器和观察回调失效', async page => {
  const widths = await page.evaluate(async () => {
    const { observeMermaidWidth } = await import('/src/mermaidWidth.ts')
    const diagram = document.createElement('div')
    diagram.style.width = '500px'
    document.body.appendChild(diagram)
    const observers = []
    const previous = window.ResizeObserver
    window.ResizeObserver = class {
      constructor(callback) { this.callback = callback; observers.push(this) }
      observe() {}
      disconnect() { this.stopped = true }
    }
    try {
      const log = []
      const watch = observeMermaidWidth(diagram, width => log.push(width))
      const resize = width => {
        diagram.style.width = width + 'px'
        observers.at(-1).callback()
      }
      const flush = () => new Promise(resolve => setTimeout(resolve, 300))
      watch.start()
      watch.start()
      resize(560)
      resize(507)
      await flush()
      resize(516)
      resize(527)
      await flush()
      resize(620)
      watch.stop(false)
      observers[0].callback()
      await flush()
      if (!observers[0].stopped || observers.length !== 1) throw new Error('观察者生命周期异常')
      watch.start()
      resize(0)
      await flush()
      watch.stop(true)
      diagram.style.width = '620px'
      watch.start()
      watch.stop(false)
      return log
    } finally {
      window.ResizeObserver = previous
    }
  })
  assert.deepEqual(widths, [500, 527, 620, 620])
})

await check('导出菜单防重入，取消后旧选项和异步回执不能影响新任务', async page => {
  const result = await page.evaluate(async () => {
    const { createMermaidExportButton } = await import('/src/mermaidExportMenu.ts')
    const jobs = []
    const exporter = createMermaidExportButton(() => 'graph LR', () => 612, (kind, code, width, current) =>
      new Promise(resolve => jobs.push({ kind, code, width, current, resolve })))
    const button = exporter.button
    document.body.appendChild(button)
    const options = () => [...document.querySelectorAll('.context-item')]
    button.click()
    const stale = options()[0]
    button.click()
    stale.click()
    const skipped = jobs.length === 0 && !options().length
    button.click()
    const copy = options()[0]
    copy.click()
    copy.click()
    const locked = button.disabled && jobs.length === 1
    exporter.cancel()
    button.click()
    options()[3].click()
    const toast = () => document.querySelector('#lector-toast')?.textContent
    const initial = toast()
    jobs[0].resolve('copied')
    await Promise.resolve()
    const isolated = !jobs[0].current() && jobs[1].current() && button.disabled && toast() === initial
    jobs[1].resolve('cancelled')
    await Promise.resolve()
    const cancelled = !button.disabled && toast() === initial
    button.click()
    exporter.destroy()
    button.click()
    return {
      skipped, locked, isolated, cancelled, closed: options().length === 0,
      commands: jobs.map(({ kind, code, width }) => [kind, code, width]),
    }
  })
  assert.deepEqual(result, {
    skipped: true, locked: true, isolated: true, cancelled: true, closed: true,
    commands: [['clipboard', 'graph LR', 612], ['jpeg', 'graph LR', 612]],
  })
})

await check('失效的导出不触发下载，Mermaid 错误将原文作为纯文本展示', async page => {
  const result = await page.evaluate(async () => {
    const { exportMermaidDiagram } = await import('/src/mermaidExport.ts')
    const { createCodePreviews } = await import('/src/codePreview.ts')
    let downloads = 0
    HTMLAnchorElement.prototype.click = () => { downloads++ }
    let current = true
    const pending = exportMermaidDiagram('svg', 'flowchart LR\n  A --> B', 500, () => current)
    current = false
    const status = await pending
    const cards = createCodePreviews(() => 'read')
    const source = 'invalid graph <em>text</em>'
    const block = document.createElement('div')
    block.innerHTML = '<pre><code class="language-mermaid"></code></pre>'
    block.querySelector('code').textContent = source
    document.body.appendChild(block)
    cards.decorate(block, block)
    await cards.whenIdle()
    const error = !!block.querySelector('.mermaid-error')?.textContent
    const raw = block.querySelector('.mermaid-source code')?.textContent
    const escaped = !block.querySelector('.mermaid-source em')
    cards.reset()
    return { status, downloads, error, raw, escaped }
  })
  assert.deepEqual(result, {
    status: 'cancelled', downloads: 0, error: true, raw: 'invalid graph <em>text</em>', escaped: true,
  })
})

await check('PNG、JPEG 和图片剪贴板都输出可解码的完整图像', async page => {
  const result = await page.evaluate(async () => {
    const { exportMermaidDiagram } = await import('/src/mermaidExport.ts')
    const source = 'flowchart LR\n  A[开始] --> B[完成]'
    const images = []
    // 在浏览器实际写出之前拦截字节，不修改系统剪贴板或下载目录。
    Object.defineProperty(navigator, 'clipboard', {
      value: { write: async ([item]) => { images.push(await item.getType('image/png')) } },
    })
    const urls = new Map()
    const create = URL.createObjectURL
    URL.createObjectURL = blob => {
      const url = create(blob)
      urls.set(url, blob)
      return url
    }
    HTMLAnchorElement.prototype.click = function () {
      const type = this.download.endsWith('.jpg') ? 'image/jpeg' : 'image/png'
      images.push(new Blob([urls.get(this.href)], { type }))
    }
    const statuses = []
    for (const kind of ['png', 'jpeg', 'clipboard']) {
      statuses.push(await exportMermaidDiagram(kind, source, 640))
    }
    const sizes = []
    const signatures = []
    for (const blob of images) {
      const bitmap = await createImageBitmap(blob)
      sizes.push([bitmap.width, bitmap.height])
      bitmap.close()
      signatures.push([...new Uint8Array(await blob.slice(0, 3).arrayBuffer())])
    }
    return { statuses, sizes, signatures }
  })
  assert.deepEqual(result.statuses, ['saved', 'saved', 'copied'])
  assert.deepEqual(result.signatures, [[137, 80, 78], [255, 216, 255], [137, 80, 78]])
  assert.ok(result.sizes[0].every(n => n > 1))
  assert.deepEqual(result.sizes[0], result.sizes[1])
  assert.deepEqual(result.sizes[0], result.sizes[2])
})

await check('实时预览改源码时撤掉旧菜单，语法错误保留上次成功图，销毁后不再接收更新', async page => {
  await page.evaluate(async () => {
    const { createMermaidLivePanel } = await import('/src/mermaidLive.ts')
    const panel = createMermaidLivePanel('graph LR\n A --> B', () => {})
    document.body.appendChild(panel.el)
    window.__panel = panel
  })
  const svg = await page.locator('.mermaid-live-body svg').first().elementHandle()
  const button = page.locator('.mermaid-live .mermaid-export')
  await button.evaluate(el => el.click())
  assert.equal(await page.locator('.context-item').count(), 4)
  await page.evaluate(() => window.__panel.update('invalid diagram'))
  assert.equal(await page.locator('.context-menu').count(), 0)
  await page.waitForSelector('.mermaid-live.has-error', { state: 'attached' })
  assert.ok(await svg.evaluate(el => el.isConnected))
  await page.evaluate(() => {
    const panel = window.__panel
    panel.destroy()
    panel.update('graph LR\n B --> C')
    panel.refresh()
    panel.el.querySelector('.mermaid-export').click()
  })
  assert.equal(await page.locator('.context-menu, .mermaid-live-body.rendering').count(), 0)
})

await check('排队时锁定主题与排版，重复预览共用绘制，导出不污染预览缓存', async page => {
  const result = await page.evaluate(async () => {
    const { renderMermaidSvg, renderMermaidExportSvg } = await import('/src/mermaid.ts')
    const source = 'flowchart LR\n A --> B'
    const unrelated = document.createElement('div')
    const prose = document.createElement('div')
    unrelated.className = prose.className = 'reading-prose'
    unrelated.style.fontSize = '11px'
    prose.style.cssText = 'width:513px;font:18px/29px monospace;letter-spacing:1px'
    document.body.append(unrelated, prose)
    const hosts = []
    const append = document.body.appendChild
    document.body.appendChild = function (node) {
      const el = append.call(this, node)
      if (el.classList?.contains('mermaid-render-host')) {
        const css = getComputedStyle(el)
        hosts.push([el.offsetWidth, css.fontSize, css.fontFamily, css.lineHeight, css.letterSpacing])
      }
      return el
    }
    const preview = width => renderMermaidSvg(source, 'light', undefined, width, prose)
    const color = value => document.documentElement.style.setProperty('--muted-foreground', value)
    color('1 22 33')
    const first = preview()
    const duplicate = preview()
    const exported = renderMermaidExportSvg(source, 'light', 640, prose)
    color('44 55 66')
    prose.style.fontSize = '23px'
    const changed = preview()
    const [a, b, file, c] = await Promise.all([first, duplicate, exported, changed])
    color('1 22 33')
    prose.style.fontSize = '18px'
    const cached = await preview()
    prose.style.letterSpacing = '2px'
    const spaced = await preview()
    await preview(700)
    return {
      hosts, same: a === b && a === cached, redrawn: spaced !== a,
      previewLabels: [a, c].every(svg => svg.includes('<foreignObject')),
      plain: !file.includes('<foreignObject'),
      colors: [a, file, c].map(svg => svg.match(/rgb\(\s*\d+[, ]+\d+[, ]+\d+\)/g)
        ?.map(value => value.match(/\d+/g).join(' ')).find(value => ['1 22 33', '44 55 66'].includes(value))),
      leaked: document.querySelectorAll('.mermaid-render-host').length,
    }
  })
  assert.deepEqual(result, {
    hosts: [
      [513, '18px', 'monospace', '29px', '1px'],
      [640, '18px', 'monospace', '29px', '1px'],
      [513, '23px', 'monospace', '29px', '1px'],
      [513, '18px', 'monospace', '29px', '2px'],
      [700, '18px', 'monospace', '29px', '2px'],
    ],
    same: true, redrawn: true, previewLabels: true, plain: true,
    colors: ['1 22 33', '1 22 33', '44 55 66'], leaked: 0,
  })
})

await check('导出语法错误释放测量容器，后续同主题预览恢复 HTML 标签', async page => {
  const result = await page.evaluate(async () => {
    const { renderMermaidSvg, renderMermaidExportSvg } = await import('/src/mermaid.ts')
    const a = renderMermaidSvg('flowchart LR\n A --> B', 'light')
    const failed = renderMermaidExportSvg('invalid diagram', 'light')
    const b = renderMermaidSvg('flowchart LR\n C --> D', 'light')
    const results = await Promise.allSettled([a, failed, b])
    return {
      states: results.map(r => r.status),
      labels: results.filter(r => r.status === 'fulfilled').map(r => r.value.includes('<foreignObject')),
      leaked: document.querySelectorAll('.mermaid-render-host').length,
    }
  })
  assert.deepEqual(result, { states: ['fulfilled', 'rejected', 'fulfilled'], labels: [true, true], leaked: 0 })
})

await check('实时预览首帧按挂载后的实际栏宽测量，挂载前销毁不会绘制', async page => {
  const sizes = await page.evaluate(async () => {
    const { createMermaidLivePanel } = await import('/src/mermaidLive.ts')
    const hosts = []
    const append = document.body.appendChild
    document.body.appendChild = function (node) {
      const el = append.call(this, node)
      if (el.classList?.contains('mermaid-render-host')) hosts.push(el.offsetWidth)
      return el
    }
    const removed = createMermaidLivePanel('graph LR\n  A --> B', () => {})
    removed.destroy()
    const panel = createMermaidLivePanel('graph LR\n  X --> Y', () => {})
    panel.el.style.width = '382px'
    document.body.append(panel.el)
    const body = panel.el.querySelector('.mermaid-live-body')
    window.__sizes = hosts
    return [body.clientWidth]
  })
  await page.waitForSelector('.mermaid-live-body svg')
  assert.deepEqual(await page.evaluate(() => window.__sizes), sizes)
})

await browser.close()
