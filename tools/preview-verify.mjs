// 通过实际文件选择器载入合成文档，覆盖预览设置订阅、绘制缓存与屏外占位。
import assert from 'node:assert/strict'
import { launchBrowser, exitSkipped } from './browser.mjs'

const browser = await launchBrowser()
if (!browser) exitSkipped('预览设置', process.argv.includes('--strict'))
const url = process.argv[2] ?? 'http://localhost:5199/'

async function check(name, raw, test) {
  const page = await browser.newPage({ colorScheme: 'light' })
  page.setDefaultTimeout(6000)
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  const settings = patch => page.evaluate(async patch => {
    // 复用开发服务器时 Vite 会给模块带上时间戳，必须命中入口实际订阅的那一份。
    const resource = performance.getEntriesByType('resource').find(r => new URL(r.name).pathname === '/src/settings.ts')
    const { getSettings, setSettings } = await import(resource?.name ?? '/src/settings.ts')
    setSettings({ ...getSettings(), ...patch }, false)
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  }, patch)
  try {
    await page.goto(url + '?doc=empty')
    const [picker] = await Promise.all([page.waitForEvent('filechooser'), page.click('.empty-open')])
    await picker.setFiles({ name: 'preview.md', mimeType: 'text/markdown', buffer: Buffer.from(raw) })
    await page.waitForSelector('#content .preview')
    await test(page, settings)
    assert.deepEqual(errors, [])
    console.log('PASS', name)
  } catch (e) {
    process.exitCode = 1
    console.error('FAIL', name, e.message)
  } finally {
    await page.close()
  }
}

const filtered = [
  '图片 <img src=boundary-wide.svg width=120/>',
  '<img src="boundary-wide.svg" style="display:none">',
  '价格 $5 - $10，见 [示例][k]',
  '[k]: https://example.com/?a=1&b=2',
].join('\n\n')
await check('原生图片按白名单渲染，引用地址和货币保持原意', filtered, async page => {
  const preview = page.locator('#content .preview')
  assert.equal(await preview.locator('img').count(), 1)
  assert.equal(await preview.locator('img[data-html-img]').getAttribute('width'), '120')
  assert.match(await preview.locator('.preform').first().textContent(), /style="display:none"/)
  assert.equal(await preview.locator('a').getAttribute('href'), 'https://example.com/?a=1&b=2')
  assert.ok((await preview.allTextContents()).join('').includes('价格 $5 - $10'))
})

const copySource = '甲\n乙 **丙\n丁** 戊\n己  \n尾\n\n~~~\nline1\nline2\n~~~'
await check('剪贴板只展开可见软换行，保留硬换行、代码和原始预览', copySource, async (page, settings) => {
  const copy = () => page.evaluate(async () => {
    const { htmlForClipboard } = await import('/src/clipboardHtml.ts')
    const root = document.querySelector('#content')
    const before = root.innerHTML
    const fragment = document.createElement('template')
    fragment.innerHTML = htmlForClipboard(root)
    const p = fragment.content.querySelector('.preview p')
    const pre = fragment.content.querySelector('.preview pre')
    return {
      unchanged: before === root.innerHTML,
      paragraph: p.innerHTML,
      code: pre.querySelector('code').textContent,
      codeBreaks: pre.querySelectorAll('br').length,
    }
  })
  await settings({ preserveSoftBreaksReading: true })
  const expected = { unchanged: true, code: 'line1\nline2', codeBreaks: 0 }
  assert.deepEqual(await copy(), { ...expected, paragraph: '甲<br>乙 <strong>丙<br>丁</strong> 戊<br>己<br>尾' })
  await settings({ preserveSoftBreaksReading: false })
  assert.deepEqual(await copy(), { ...expected, paragraph: '甲\n乙 <strong>丙\n丁</strong> 戊\n己<br>尾' })
})

const raw = '==mark== :smile: $x^2$\n\n![demo](test.png)\n\nedit me'
await check('扩展开关双向更新，保留图片和 CSS 控制的预览', raw, async (page, settings) => {
  const p = page.locator('#content .preview p').first()
  await p.locator('.katex').waitFor()
  const image = await page.locator('#content .preview img').first().elementHandle()
  const before = await p.elementHandle()
  await settings({ preserveSoftBreaksReading: false, fontSize: 19 })
  assert.ok(await before.evaluate(el => el.isConnected))
  await settings({ markHighlight: false })
  assert.equal(await p.locator('mark').count(), 0)
  assert.ok((await p.textContent()).includes('==mark== 😄'))
  await settings({ emojiShortcodes: false, math: false })
  assert.equal(await p.textContent(), '==mark== :smile: $x^2$')
  await settings({ markHighlight: true, math: true, emojiShortcodes: true })
  await p.locator('.katex').waitFor()
  assert.equal(await p.locator('mark').count(), 1)
  assert.ok((await p.textContent()).includes('😄'))
  assert.ok(await image.evaluate(el => el.isConnected))
  assert.equal(await page.locator('html.dirty').count(), 0)
})

await check('改设置不拆聚焦块，切换源码档后重用最新偏好', raw, async (page, settings) => {
  await page.click('button[data-mode=edit]')
  await page.getByText('edit me', { exact: true }).click()
  const cm = await page.waitForSelector('.focused .cm-content')
  await page.keyboard.press('End')
  await page.keyboard.insertText('!')
  await settings({ markHighlight: false })
  assert.ok(await cm.evaluate(el => el.isConnected && document.activeElement === el))
  assert.equal(await page.locator('#content mark').count(), 0)
  await page.keyboard.press('ControlOrMeta+z')
  assert.equal(await cm.textContent(), 'edit me')
  await page.click('button[data-mode=source]')
  const source = await page.waitForSelector('.source-doc-host .cm-content')
  await settings({ emojiShortcodes: false, markHighlight: true })
  assert.ok(await source.evaluate(el => el.isConnected))
  await page.click('button[data-mode=read]')
  await page.waitForSelector('#content mark')
  assert.ok((await page.locator('#content .preview p').first().textContent()).includes(':smile:'))
})

await check('屏外块再次进入视口时按新设置绘制', '==start==\n\n' + 'body\n\n'.repeat(320) + '==end==', async (page, settings) => {
  const first = page.locator('#content .block').first()
  await first.locator('mark').waitFor()
  await page.waitForFunction(() => document.querySelectorAll('#content .block').length > 600)
  await page.evaluate(() => document.querySelector('#content').scrollTop = 1e7)
  await page.locator('#content mark', { hasText: 'end' }).waitFor()
  await settings({ markHighlight: false })
  await page.evaluate(() => document.querySelector('#content').scrollTop = 0)
  await first.locator('p', { hasText: '==start==' }).waitFor()
})

const long = '正文'.repeat(110).concat('\n\n').repeat(650) + 'tail $z^2$'
await check('尾部分片和屏外占位中的公式最终会绘制', long, async (page, settings) => {
  await page.waitForFunction(() => document.querySelectorAll('#content .block').length >= 1300)
  await page.evaluate(() => document.querySelector('#content').scrollTop = 1e7)
  await page.waitForSelector('#content .katex')
  await settings({ math: false })
  await page.locator('#content p', { hasText: 'tail $z^2$' }).waitFor()
  await settings({ math: true })
  await page.waitForSelector('#content .katex')
})

const graph = '~~~mermaid\nflowchart LR\n A --> B\n~~~\n\nunchanged'
await check('Mermaid 随系统主题和配置刷新，普通段落保持原节点', graph, async (page, settings) => {
  await settings({ theme: 'system' })
  const svg = page.locator('.mermaid-diagram svg').first()
  const p = await page.locator('#content .preview > p', { hasText: 'unchanged' }).elementHandle()
  const light = await svg.elementHandle({ timeout: 15000 })
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.waitForFunction(el => !el.isConnected, light)
  const dark = await svg.elementHandle()
  await settings({ mermaidConfig: '{"themeVariables":{"lineColor":"#1a2b3c"}}' })
  await page.waitForFunction(el => !el.isConnected, dark)
  await svg.waitFor()
  assert.match(await svg.innerHTML(), /#1a2b3c/i)
  assert.ok(await p.evaluate(el => el.isConnected))
})

await check('聚焦图表随配置刷新，CM 不重挂', graph.replaceAll('~~~', '```'), async (page, settings) => {
  await page.click('button[data-mode=edit]')
  await page.locator('#content .block[data-kind=code]').click({ position: { x: 4, y: 8 } })
  const cm = await page.waitForSelector('.focused .cm-content')
  const svg = page.locator('.mermaid-live-body .mermaid-svg svg').first()
  const first = await svg.elementHandle({ timeout: 15000 })
  await settings({ mermaidConfig: '{"themeVariables":{"lineColor":"#abcdef"}}' })
  await page.waitForFunction(el => !el.isConnected, first)
  assert.match(await svg.innerHTML(), /#abcdef/i)
  assert.ok(await cm.evaluate(el => el.isConnected))
})

await check('同一栏宽下改字号重测图表，切回原字号复用缓存，普通段落保持挂载', graph, async (page, settings) => {
  await settings({ fontSize: 17 })
  const svg = page.locator('.mermaid-diagram svg').first()
  const first = await svg.elementHandle({ timeout: 15000 })
  const id = await first.getAttribute('id')
  const paragraph = await page.locator('#content .preview > p', { hasText: 'unchanged' }).elementHandle()
  await settings({ fontSize: 24 })
  await page.waitForFunction(el => !el.isConnected, first)
  const second = await svg.elementHandle()
  assert.notEqual(await second.getAttribute('id'), id)
  await settings({ fontSize: 17 })
  await page.waitForFunction(el => !el.isConnected, second)
  assert.equal(await svg.getAttribute('id'), id)
  assert.ok(await paragraph.evaluate(el => el.isConnected))
})

await browser.close()
