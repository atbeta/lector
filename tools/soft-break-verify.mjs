// 软换行偏好回归（Typora 同款）：
//   - 阅读默认保留段内单个换行，关闭后按 CommonMark 合并为空格；
//   - 导出/打印默认合并，打开后在打印样式（html.printing）下保留；
//   - 两个开关互不干扰：阅读开关不影响打印，导出开关不影响屏幕。
//
// 判定看真实排版：段落里写入 3 行文本，数 Range 的 client rects 落在几个不同的
// 行顶（而不是只看类名）——CSS 的 pre-line 若没生效，三行会被折成一行。
import { launchBrowser, exitSkipped } from './browser.mjs'

const URL_ARG = process.argv[2] ?? 'http://localhost:5199/'
let errors = 0
const fail = (msg) => {
  errors++
  console.log(`ERROR ${msg}`)
}
const info = (msg) => console.log(`INFO  ${msg}`)

const browser = await launchBrowser()
if (!browser) exitSkipped('软换行偏好验证', process.argv.includes('--strict'))
const page = await browser.newPage({
  viewport: { width: 1200, height: 820 },
  locale: 'zh-CN',
  permissions: ['clipboard-read', 'clipboard-write'],
})

async function load(settings) {
  await page.goto(URL_ARG, { waitUntil: 'load' })
  await page.evaluate(
    (s) => {
      window.localStorage.setItem('lector-settings', JSON.stringify({ theme: 'light', ...s }))
    },
    settings,
  )
  await page.reload({ waitUntil: 'load' })
  await page.waitForSelector('#content .block .reading-prose p', { timeout: 10000 })
  await page.waitForTimeout(200)
}

async function measure(addPrinting = false) {
  return page.evaluate((print) => {
    const root = document.documentElement
    if (print) root.classList.add('printing')
    const p = document.querySelector('#content .block .reading-prose p')
    p.textContent = '第一行\n第二行\n第三行'
    const cs = getComputedStyle(p)
    const range = document.createRange()
    range.selectNodeContents(p)
    const tops = new Set(
      [...range.getClientRects()]
        .filter((r) => r.width > 0 || r.height > 0)
        .map((r) => Math.round(r.top)),
    )
    const result = {
      whiteSpace: cs.whiteSpace,
      lines: tops.size,
      height: Math.round(p.getBoundingClientRect().height),
      classes: root.className,
    }
    if (print) root.classList.remove('printing')
    return result
  }, addPrinting)
}

/** 右键一个段落块 → 点「复制为 HTML」，读回剪贴板里的 HTML 字符串。 */
async function copyParagraphHtml() {
  await page.evaluate(() => {
    const p = document.querySelector('#content .block[data-kind="paragraph"] .reading-prose p')
    p.textContent = '第一行\n第二行\n第三行'
  })
  const block = page.locator('#content .block[data-kind="paragraph"]').first()
  await block.scrollIntoViewIfNeeded()
  const box = await block.boundingBox()
  if (!box) throw new Error('段落块没有布局盒子')
  await page.mouse.click(box.x + 32, box.y + 18, { button: 'right' })
  await page.waitForSelector('.context-menu', { timeout: 3000 })
  const item = page.locator('.context-item', { hasText: '复制为 HTML' })
  if ((await item.count()) === 0) throw new Error('块菜单里没有「复制为 HTML」')
  await item.first().click()
  await page.waitForTimeout(250)
  return page.evaluate(() => navigator.clipboard.readText())
}

try {
  await load({})
  const d = await measure()
  if (!d.classes.includes('soft-breaks-reading')) fail('默认应挂 soft-breaks-reading 类')
  if (d.whiteSpace !== 'pre-line') fail(`默认阅读应 pre-line，实为 ${d.whiteSpace}`)
  if (d.lines < 3) fail(`默认阅读三行应显示为至少三行，实为 ${d.lines} 行`)
  info(`默认：${d.whiteSpace} / ${d.lines} 行 / 高 ${d.height}px`)

  await load({ preserveSoftBreaksReading: false })
  const off = await measure()
  if (off.whiteSpace === 'pre-line') fail('阅读关闭后仍是 pre-line')
  if (off.lines !== 1) fail(`阅读关闭后应合并为一行，实为 ${off.lines} 行`)
  info(`阅读关闭：${off.whiteSpace} / ${off.lines} 行 / 高 ${off.height}px`)

  await load({ preserveSoftBreaksReading: false, preserveSoftBreaksExport: true })
  const exportScreen = await measure()
  if (exportScreen.whiteSpace === 'pre-line') fail('导出打开不应影响屏幕阅读')
  if (exportScreen.lines !== 1) fail(`导出打开、屏幕应仍为一行，实为 ${exportScreen.lines} 行`)
  const exportPrint = await measure(true)
  if (exportPrint.whiteSpace !== 'pre-line') fail(`打印时导出开关应使 white-space 为 pre-line，实为 ${exportPrint.whiteSpace}`)
  if (exportPrint.lines < 3) fail(`打印时导出开关三行应显示为至少三行，实为 ${exportPrint.lines} 行`)
  info(`导出开启：屏幕 ${exportScreen.lines} 行；打印 ${exportPrint.lines} 行`)

  await load({ preserveSoftBreaksReading: true, preserveSoftBreaksExport: false })
  const printCollapse = await measure(true)
  if (printCollapse.whiteSpace === 'pre-line') fail('导出默认合并时打印仍是 pre-line')
  if (printCollapse.lines !== 1) fail(`导出默认合并时打印应为一整行，实为 ${printCollapse.lines} 行`)
  info(`导出默认：打印 ${printCollapse.lines} 行`)

  // 复制为 HTML：屏幕保留换行时，复制件必须带 <br> 而不是只靠 CSS 的字面换行。
  await load({})
  const copyKeep = await copyParagraphHtml()
  if (!/<br\s*\/?>/i.test(copyKeep)) fail(`阅读保留时复制的 HTML 缺 <br>：${copyKeep}`)
  if (!/第一行\s*<br\s*\/?>\s*第二行/.test(copyKeep)) fail(`复制 HTML 的行结构不对：${copyKeep}`)
  info('复制为 HTML（保留）：已写入 <br>')

  // 阅读关闭时复制的 HTML 与屏幕一致（合并），不强行插入 <br>。
  await load({ preserveSoftBreaksReading: false })
  const copyCollapse = await copyParagraphHtml()
  if (/<br\s*\/?>/i.test(copyCollapse)) fail(`阅读关闭时复制的 HTML 不该出现 <br>：${copyCollapse}`)
  if (!copyCollapse.includes('第一行\n第二行')) fail(`阅读关闭时复制 HTML 应保留合并的文本：${copyCollapse}`)
  info('复制为 HTML（合并）：保持原样')
} catch (e) {
  fail(`异常：${e instanceof Error ? e.message : String(e)}`)
}
await browser.close()
console.log(errors ? `${errors} error` : '0 error')
process.exit(errors ? 1 : 0)
