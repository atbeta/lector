// 用真实 EditorView 验证装配、键盘优先级与挂载边界。剪贴板仅使用合成事件。
import assert from 'node:assert/strict'
import { launchBrowser, exitSkipped } from './browser.mjs'

const browser = await launchBrowser()
if (!browser) exitSkipped('CodeMirror', process.argv.includes('--strict'))
const url = process.argv[2] ?? 'http://localhost:5199/'

async function check(name, test, { windows = false } = {}) {
  const page = await browser.newPage()
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  try {
    // CM 载入模块时读取 platform，应用快捷键在触发时读取 userAgent，两者必须一致。
    if (windows) {
      await page.addInitScript(() => {
        Object.defineProperty(navigator, 'platform', { value: 'Win32' })
        Object.defineProperty(navigator, 'userAgent', {
          value: navigator.userAgent.replace(/\([^)]*\)/, '(Windows NT 10.0; Win64; x64)'),
        })
      })
    }
    await page.goto(url + '?doc=empty')
    await page.waitForSelector('.empty-open')
    await page.evaluate(async () => {
      const { mountEditor } = await import('/src/cm.ts')
      const host = document.createElement('div')
      host.style.cssText = 'position:fixed;inset:80px 50px;background:white;z-index:10'
      document.body.appendChild(host)
      // 只测 CM 的键位，页面本身没有打开文档。
      host.addEventListener('keydown', event => event.stopPropagation())
      const mount = (doc, options = {}, onChange = () => {}) => {
        const handle = mountEditor(host, doc, onChange, {
          autoCharacterPairs: false, showWhitespace: false, ...options,
        })
        handle.view.focus()
        return handle
      }
      const key = (view, key, shiftKey = false) => {
        const mac = /Mac/.test(navigator.platform)
        const mod = key.length === 1
        const event = new KeyboardEvent('keydown', {
          key: shiftKey ? key.toUpperCase() : key,
          keyCode: mod ? key.toUpperCase().charCodeAt(0) : 13,
          shiftKey, metaKey: mod && mac, ctrlKey: mod && !mac, bubbles: true, cancelable: true,
        })
        view.contentDOM.dispatchEvent(event)
        return event.defaultPrevented
      }
      window.fixture = { mount, key, tick: () => new Promise(resolve => setTimeout(resolve, 0)) }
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

await check('结构键优先于 Markdown 续行，块内围栏展开，整篇两档保持普通换行', async page => {
  const result = await page.evaluate(() => {
    const { mount, key } = window.fixture
    const docs = []
    let calls = 0
    const structuralKeymap = { Enter() { calls++; return true } }
    function enter(doc, options) {
      const cm = mount(doc, options)
      cm.view.dispatch({ selection: { anchor: doc.length } })
      key(cm.view, 'Enter')
      docs.push(cm.view.state.doc.toString())
      cm.destroy()
    }
    enter('- item', { structuralKeymap })
    enter('first\n```', { structuralKeymap: { Enter: () => false } })
    enter('```', { structuralKeymap, wholeDocument: true })
    enter('```', { structuralKeymap, wholeDocument: true, largeDocument: true })
    return { docs, calls }
  })
  assert.deepEqual(result, { docs: ['- item', 'first\n```\n\n```', '```\n', '```\n'], calls: 1 })
})

await check('重挂保留撤销和重做，只触发新配置，卸载后旧按键不能落到新挂载', async page => {
  const result = await page.evaluate(async () => {
    const { mount, key, tick } = window.fixture
    const log = []
    const first = mount('A', {
      onUndoFallback: () => log.push('stale-undo'),
      onRedoFallback: () => log.push('stale-redo'),
    }, text => log.push('first:' + text))
    key(first.view, 'z')
    key(first.view, 'z', true)
    first.view.dispatch({ changes: { from: 1, insert: 'B' } })
    key(first.view, 'z')
    const saved = first.view.state
    first.destroy()
    first.destroy()
    const second = mount('A', {
      initialState: saved, lineNumbers: true,
      onUndoFallback: () => log.push('undo'),
      onRedoFallback: () => log.push('redo'),
    }, text => log.push('second:' + text))
    const gutter = !!second.view.dom.querySelector('.cm-lineNumbers')
    await tick()
    key(second.view, 'z', true)
    key(second.view, 'z', true)
    log.push('before-timeout')
    await tick()
    key(second.view, 'z')
    key(second.view, 'z')
    await tick()
    second.destroy()
    return { log, gutter }
  })
  assert.deepEqual(result, {
    log: ['first:AB', 'first:A', 'second:AB', 'before-timeout', 'redo', 'second:A', 'undo'],
    gutter: true,
  })
})

await check('HTML 粘贴替换选区并可整笔撤销，代码块和无格式增益的粘贴保留纯文本', async page => {
  const result = await page.evaluate(() => {
    const { mount, key } = window.fixture
    const paste = (enabled, html, plain) => {
      const cm = mount('abc', { pasteHtmlAsMarkdown: enabled })
      const { view } = cm
      view.dispatch({ selection: { anchor: 1, head: 2 } })
      const data = new DataTransfer()
      data.setData('text/html', html)
      data.setData('text/plain', plain)
      view.contentDOM.dispatchEvent(new ClipboardEvent('paste', {
        clipboardData: data, bubbles: true, cancelable: true,
      }))
      const after = [view.state.doc.toString(), view.state.selection.main.head]
      key(view, 'z')
      after.push(view.state.doc.toString())
      cm.destroy()
      return after
    }
    return [
      paste(true, '<strong>甲</strong>', '甲'),
      paste(false, '<strong>甲</strong>', '甲'),
      paste(true, '<p>a b</p>', 'a   b'),
      paste(true, '<strong>链接</strong>', 'https://example.org'),
      paste(false, '<strong>链接</strong>', 'https://example.org'),
    ]
  })
  assert.deepEqual(result, [
    ['a**甲**c', 6, 'abc'], ['a甲c', 2, 'abc'], ['aa   bc', 6, 'abc'],
    ['a[b](https://example.org)c', 'a[b](https://example.org)'.length, 'abc'],
    ['ahttps://example.orgc', 'ahttps://example.org'.length, 'abc'],
  ])
})

await check('整篇两档共用查找与局部格式事务，已有链接只动选区，销毁后查找失效', async page => {
  const results = await page.evaluate(() => {
    const { mount, key } = window.fixture
    return [false, true].map(largeDocument => {
      const ranges = []
      let copies = 0
      const cm = mount('A\n甲乙\n[x](url)', {
        wholeDocument: true, largeDocument,
        onDocChanged: desc => desc.iterChangedRanges((a, b) => ranges.push([a, b])),
      }, () => copies++)
      const { view } = cm
      cm.applyFind([{ start: 2, end: 4 }], 0)
      const hit = view.dom.querySelector('.find-hit--current')?.textContent
      cm.clearFind()
      const cleared = !view.dom.querySelector('.find-hit')
      view.dispatch({ selection: { anchor: 5, head: 13 } })
      key(view, 'k')
      const { from, to } = view.state.selection.main
      view.dispatch({ selection: { anchor: 2, head: 4 } })
      key(view, 'b')
      const bold = view.state.doc.toString()
      key(view, 'z')
      const restored = view.state.doc.toString()
      cm.destroy()
      const state = view.state
      cm.applyFind([{ start: 0, end: 1 }], 0)
      cm.clearFind()
      return { hit, cleared, ranges, copies, from, to, bold, restored, idle: state === view.state }
    })
  })
  for (const result of results) {
    assert.deepEqual(result, {
      hit: '甲乙', cleared: true, ranges: [[2, 2], [4, 4], [2, 4], [6, 8]], copies: 0,
      from: 9, to: 12, bold: 'A\n**甲乙**\n[x](url)', restored: 'A\n甲乙\n[x](url)', idle: true,
    })
  }
})

await check('选区上报使用本次快照，正文回调同步卸载后停止上报旧选区', async page => {
  const result = await page.evaluate(() => {
    const { mount } = window.fixture
    let selection
    const events = []
    const cm = mount('甲乙', {
      onSelectionChange: sel => {
        if (sel) selection = sel
        events.push(sel ? 'selected' : 'clear')
      },
    }, () => cm.destroy())
    events.length = 0
    cm.view.dispatch({ selection: { anchor: 0, head: 2 } })
    cm.view.dispatch({ changes: { from: 0, to: 2, insert: '新' } })
    return { events, text: selection.text, width: selection.rect.width > 0, removed: !cm.view.dom.isConnected }
  })
  assert.deepEqual(result, { events: ['selected'], text: '甲乙', width: true, removed: true })
})

await check('同一次挂载中插入链接按当前语言取占位，光标选中地址', async page => {
  const results = await page.evaluate(async () => {
    const { mount, key } = window.fixture
    // Vite 热更新后模块 URL 带时间戳，切换入口实际使用的语言实例。
    const resource = performance.getEntriesByType('resource').find(r => new URL(r.name).pathname === '/src/i18n.ts')
    const { applyLanguage } = await import(resource?.name ?? '/src/i18n.ts')
    const cm = mount('')
    const { view } = cm
    const output = []
    for (const locale of ['zh-CN', 'en']) {
      applyLanguage(locale)
      key(view, 'k')
      const { from, to } = view.state.selection.main
      output.push([view.state.doc.toString(), view.state.sliceDoc(from, to)])
      key(view, 'z')
    }
    cm.destroy()
    return output
  })
  assert.deepEqual(results, [['[链接文字](url)', 'url'], ['[Link text](url)', 'url']])
})

await check('模拟 Windows 键位，Ctrl+Shift+Z 和 Ctrl+Y 都先重做当前输入，见底再交给块级历史', async page => {
  await page.evaluate(() => {
    const { mount } = window.fixture
    const log = []
    const cm = mount('A', { onRedoFallback: () => log.push('fallback') }, text => log.push(text))
    cm.view.dispatch({ changes: { from: 1, insert: 'B' } })
    window.redo = { cm, log }
  })
  for (const combo of ['Control+z', 'Control+Shift+Z', 'Control+z', 'Control+y', 'Control+y']) {
    await page.keyboard.press(combo)
  }
  const log = await page.evaluate(async () => {
    await window.fixture.tick()
    window.redo.cm.destroy()
    return window.redo.log
  })
  assert.deepEqual(log, ['AB', 'A', 'AB', 'A', 'AB', 'fallback'])
}, { windows: true })

await browser.close()
