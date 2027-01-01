// 真实入口只替换壳的异步读设置和文件选择器，控制用户操作与启动的先后顺序。
import assert from 'node:assert/strict'
import { exitSkipped, launchBrowser } from './browser.mjs'

const browser = await launchBrowser()
if (!browser) exitSkipped('窗口启动', process.argv.includes('--strict'))
const url = process.argv[2] ?? 'http://localhost:5199/'

async function verify(name, check) {
  const page = await browser.newPage({ locale: 'zh-CN', userAgent: 'Windows NT 10.0', colorScheme: 'light' })
  const errors = []
  page.on('pageerror', e => errors.push(String(e)))
  try {
    await page.route(u => u.pathname.endsWith('/shell-web/src/platform.ts') && !u.searchParams.has('real'), route => {
      const original = new URL(route.request().url())
      original.searchParams.set('real', '1')
      return route.fulfill({
        contentType: 'text/javascript',
        body: `
          export * from ${JSON.stringify(original.href)}
          export function loadSettings() {
            return new Promise((resolve, reject) => {
              window.finishSettings = resolve
              window.failSettings = reject
            })
          }
          export function pickAndRead() {
            return new Promise(resolve => { window.finishPick = resolve })
          }
        `,
      })
    })
    await page.goto(url + '?doc=blank')
    page.setDefaultTimeout(4500)
    await page.waitForFunction(() => !!window.finishSettings)
    await check(page)
    assert.deepEqual(errors, [])
    console.log('PASS', name)
  } catch (error) {
    process.exitCode = 1
    console.error('FAIL', name, error.message)
  } finally {
    await page.close()
  }
}

const hide = (page, persisted) => page.evaluate(persisted => {
  window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted }))
}, persisted)
const nextFrame = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
const finish = async page => {
  await page.evaluate(() => window.finishSettings({ language: 'en', theme: 'system' }))
  await page.waitForSelector('.lightbox', { state: 'attached' })
}

await verify('设置挂起时窗口控件可见，缓存恢复后只挂载一次交互与启动文档', async page => {
  assert.equal(await page.locator('.win-btn').count(), 3)
  assert.equal(await page.locator('.lightbox, #content .cm-content').count(), 0)
  await hide(page, true)
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })))
  await finish(page)
  await page.waitForSelector('#content .cm-content')
  assert.equal(await page.locator('.lightbox').count(), 1)
  assert.equal(await page.locator('html').getAttribute('lang'), 'en')
  assert.match(await page.title(), /blank.md/)
})

await verify('等待设置时已打开文档，迟到的宽列设置不再切换侧栏', async page => {
  await page.keyboard.press('Control+n')
  await page.waitForSelector('#content .cm-content')
  const docked = () => page.evaluate(() => document.documentElement.classList.contains('sidebar-docked'))
  assert.equal(await docked(), true)
  await page.evaluate(() => window.finishSettings({ readingWidth: 1600 }))
  await page.waitForSelector('.lightbox', { state: 'attached' })
  assert.equal(await page.evaluate(() => document.documentElement.style.getPropertyValue('--reading-max-w')), '1600px')
  assert.equal(await docked(), true)
  assert.equal(await page.evaluate(() => localStorage.getItem('lector-sidebar')), null)
})

await verify('等待设置时已新建并输入，启动样例不得覆盖用户正文', async page => {
  await page.keyboard.press('Control+n')
  await page.waitForSelector('#content .cm-content')
  await page.keyboard.insertText('keep this draft')
  const title = await page.title()
  assert.match(title, /●/)
  await finish(page)
  assert.equal(await page.title(), title)
  assert.equal(await page.locator('#content .cm-content').textContent(), 'keep this draft')
  assert.equal(await page.locator('#save-btn').isDisabled(), false)
})

await verify('设置完成时用户正在选文件，等选择完成后保留用户打开的文件', async page => {
  await page.click('#open-btn')
  await page.waitForFunction(() => !!window.finishPick)
  await finish(page)
  assert.doesNotMatch(await page.title(), /blank.md/)
  await page.evaluate(() => window.finishPick({ path: 'chosen.md', content: '# selected', mtime_ms: 1 }))
  await page.waitForFunction(() => document.title.includes('chosen.md'))
  assert.match(await page.locator('#content').textContent(), /selected/)
})

await verify('设置完成时选择器仍打开，用户取消后继续启动', async page => {
  await page.click('#open-btn')
  await page.waitForFunction(() => !!window.finishPick)
  await finish(page)
  await page.evaluate(() => window.finishPick(null))
  await page.waitForFunction(() => document.title.includes('blank.md'))
})

await verify('等待设置时新建又关闭，保留空态，不重新打开样例', async page => {
  await page.keyboard.press('Control+n')
  await page.waitForSelector('#content .cm-content')
  await page.evaluate(() => window.dispatchEvent(new KeyboardEvent('keydown', {
    ctrlKey: true, key: 'w', cancelable: true,
  })))
  await page.waitForSelector('.empty-new')
  await finish(page)
  await page.waitForSelector('.empty-new')
  assert.equal(await page.title(), 'Lector')
  assert.equal(await page.locator('#content .cm-content').count(), 0)
})

await verify('选择文件期间退出，迟到的选择结果与启动任务均不得打开文档', async page => {
  await page.click('#open-btn')
  await page.waitForFunction(() => !!window.finishPick)
  await finish(page)
  await hide(page, false)
  await page.evaluate(() => window.finishPick({ path: 'late.md', content: 'late', mtime_ms: 1 }))
  await nextFrame(page)
  assert.doesNotMatch(await page.title(), /late.md|blank.md/)
  assert.equal(await page.locator('#content .block, #content .cm-content').count(), 0)
})

await verify('设置读取失败后使用默认值，侧栏首帧过渡抑制自动解除', async page => {
  await page.evaluate(() => window.failSettings(new Error('unavailable')))
  await page.waitForSelector('#content .cm-content')
  await nextFrame(page)
  assert.equal(await page.evaluate(() => document.documentElement.classList.contains('sidebar-boot')), false)
})

await verify('设置返回前离开，不应用迟到的主题、不挂载交互或打开文档', async page => {
  await hide(page, false)
  await page.evaluate(() => window.finishSettings({ theme: 'dark' }))
  await nextFrame(page)
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'light')
  assert.equal(await page.locator('.win-btn, #sidebar, .lightbox, #content .cm-content').count(), 0)
})

await verify('退出时释放侧栏和系统配色监听，缓存期间仍可跟随配色', async page => {
  await finish(page)
  await hide(page, true)
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark')
  await hide(page, false)
  await page.emulateMedia({ colorScheme: 'light' })
  await nextFrame(page)
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'dark')
  assert.equal(await page.locator('.win-btn, #sidebar, .lightbox').count(), 0)
})

await browser.close()
