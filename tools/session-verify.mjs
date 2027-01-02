// 用可控的 IO 完成顺序验证会话转换，真实 CM、IndexedDB 和恢复条都留在页面内。
import assert from 'node:assert/strict'
import { launchBrowser, exitSkipped } from './browser.mjs'
import { mountControllers } from './controller-fixture.mjs'

const browser = await launchBrowser()
if (!browser) exitSkipped('文档生命周期', process.argv.includes('--strict'))
const url = process.argv[2] ?? 'http://localhost:5199/'

async function verify(name, test, beforeNavigation) {
  const page = await browser.newPage()
  const errors = []
  page.on('pageerror', e => errors.push(String(e)))
  try {
    await beforeNavigation?.(page)
    await page.goto(url + '?doc=empty')
    await page.evaluate(mountControllers)
    await test(page)
    assert.deepEqual(errors, [])
    console.log('PASS', name)
  } catch (err) {
    process.exitCode = 1
    console.error('FAIL', name, err.message)
  } finally {
    await page.close()
  }
}

// 在真实入口装配时立即读取依赖，防止构造函数只能靠延迟调用躲过未初始化的变量。
async function probeStartup(page) {
  const probes = [
    ['editorChrome', 'createEditorChrome', '[deps.getSession().source, deps.isLarge(), deps.sourcePlainText(), deps.getViewMode()]'],
    ['outline', 'createOutline', '[deps.getBlocks().length, deps.isLargeDocument(), deps.isSourceDocument()]'],
    ['readingPositionController', 'createReadingPositionController', '[deps.getPath() ?? null, !!deps.getScroller()]'],
  ]
  for (const [module, factory, read] of probes) {
    // 复用开发服务器时 Vite 会给更新过的模块加时间戳，探针自身导入的原模块必须放行。
    const target = url => url.pathname === '/src/' + module + '.ts' && !url.searchParams.has('startup-probe')
    await page.route(target, route => {
      const original = './' + module + '.ts?startup-probe'
      return route.fulfill({
        contentType: 'text/javascript',
        body: `
          export * from '${original}'
          import { ${factory} as create } from '${original}'
          export function ${factory}(deps) {
            window.__initial ??= {}
            window.__initial.${module} = ${read}
            return create(deps)
          }
        `,
      })
    })
  }
}

await verify('顶栏、大纲和阅读位置在构造时即可读取当前编辑器', async page => {
  const initial = await page.evaluate(() => window.__initial)
  assert.deepEqual(initial?.editorChrome, [null, false, null, 'read'])
  assert.deepEqual(initial?.outline, [0, false, false])
  assert.deepEqual(initial?.readingPositionController, [null, true])
  await page.waitForSelector('.empty-new', { timeout: 3000 })
  assert.equal(await page.locator('.mode-opt[aria-checked="true"]').getAttribute('data-mode'), 'read')
}, probeStartup)

await verify('新建文档、顶栏按钮和快捷键共用同一个档位', async page => {
  const mod = process.platform === 'darwin' ? 'Meta' : 'Control'
  const checkMode = async expected => {
    const state = await page.evaluate(() => [
      document.documentElement.dataset.mode,
      ...Array.from(document.querySelectorAll('.mode-opt[aria-checked="true"]'), el => el.dataset.mode),
    ])
    assert.deepEqual(state, [expected, expected])
  }
  await page.click('.empty-new', { timeout: 3000 })
  await page.waitForSelector('#content .cm-content', { timeout: 3000 })
  await checkMode('edit')
  await page.click('.mode-opt[data-mode="read"]', { timeout: 3000 })
  await checkMode('read')
  assert.equal(await page.locator('#content .cm-content').count(), 0)
  await page.keyboard.press(mod + '+e')
  await checkMode('edit')
  await page.keyboard.press(mod + '+3')
  await checkMode('source')
  assert.equal(await page.locator('#content .cm-content').count(), 1)
  await page.keyboard.press(mod + '+1')
  await checkMode('read')
  assert.equal(await page.locator('#content .cm-content').count(), 0)
})

await verify('编辑器可独立切档，订阅随实例隔离，退订后不再通知', async page => {
  const result = await page.evaluate(async () => {
    const { editor, files, getViewMode, setMode } = window.__it
    const modes = []
    const dirty = []
    await setMode('edit')
    const detach = editor.subscribeView({
      onModeChange: () => modes.push(getViewMode()),
      onDirty: () => dirty.push(editor.getSession().dirty),
      refreshOutline() {}, resetOutline() {}, renderOutline() {},
      restoreReadingPosition() {}, scheduleRecordPosition() {}, onStatus() {},
    })
    files.loadSession('/review/large.md', 'large', 1, 22_000_000)
    const scroller = editor.activeScroller()
    await setMode('read')
    await setMode('edit')
    const locked = [getViewMode(), editor.isLarge(), !!scroller && scroller === editor.activeScroller(), editor.allRawText()]
    files.loadSession('/review/blank.md', '', 2)
    const blank = [getViewMode(), editor.isLarge(), editor.isSourceMode(), editor.getSession().dirty]
    const latestDirty = dirty.at(-1)
    detach()
    detach()
    const count = dirty.length
    await setMode('source')
    editor.getCmView().dispatch({ changes: { from: 0, insert: 'new' } })
    return { modes, locked, blank, latestDirty, detached: dirty.length === count,
      after: [getViewMode(), editor.getSession().dirty, document.documentElement.dataset.mode] }
  })
  assert.deepEqual(result, {
    modes: ['source', 'edit'], locked: ['source', true, true, 'large'],
    blank: ['edit', false, false, false], latestDirty: false, detached: true,
    after: ['source', true, 'read'],
  })
})

await verify('大纲、草稿和状态栏在编辑与保存时读到同一版本的脏状态', async page => {
  const result = await page.evaluate(async () => {
    const { editor, files } = window.__it
    files.loadSession('/review/dirty.md', '# 旧标题', 1)
    const events = []
    const record = kind => {
      const { revision, dirty } = editor.file.state()
      events.push([kind, revision, dirty, document.documentElement.classList.contains('dirty')])
    }
    editor.subscribeView({
      onModeChange() {}, refreshOutline: () => record('outline'), onDirty: () => record('dirty'),
      resetOutline() {}, renderOutline() {}, restoreReadingPosition() {}, scheduleRecordPosition() {}, onStatus() {},
    })
    editor.file.onContentChange(() => record('content'))
    editor.replaceInDocument('旧标题', '新标题')
    await files.persistToDisk()
    return events
  })
  assert.deepEqual(result, [true, false].flatMap(dirty =>
    ['outline', 'content', 'dirty'].map(kind => [kind, 1, dirty, dirty])))
})

await verify('大纲刷新时重开同路径，旧编辑不能触发新会话的草稿通知', async page => {
  const result = await page.evaluate(() => {
    const { editor, files } = window.__it
    const path = '/review/reentrant.md'
    files.loadSession(path, '旧正文', 1)
    const events = []
    editor.file.onContentChange(() => events.push(editor.file.captureDraft()))
    const stop = editor.subscribeView({
      onModeChange() {}, onDirty() {}, resetOutline() {}, renderOutline() {},
      restoreReadingPosition() {}, scheduleRecordPosition() {}, onStatus() {},
      refreshOutline() { stop(); files.loadSession(path, '新正文', 1) },
    })
    editor.replaceInDocument('旧', '改')
    return [events, editor.allRawText(), editor.file.state().dirty]
  })
  assert.deepEqual(result, [[], '新正文', false])
})

await verify('整篇编辑器视图与滚动容器一致，只有普通源码档提供全文统计', async page => {
  const result = await page.evaluate(async () => {
    const { editor, files, setMode } = window.__it
    const inspect = () => [editor.getCmView()?.scrollDOM === editor.activeScroller(),
      editor.isSourceMode(), editor.sourcePlainText()]
    files.loadSession('/review/a.md', 'source', 1)
    await setMode('source')
    const source = inspect()
    files.loadSession('/review/b.md', 'large', 2, 22_000_000)
    const large = inspect()
    await files.closeFile()
    return [source, large, editor.getCmView() === null]
  })
  assert.deepEqual(result, [[true, true, 'source'], [true, false, null], true])
})

for (const scenario of ['cut-ok', 'cut-failed', 'cut-edit', 'cut-read', 'cut-reopen', 'read', 'reopen']) {
  await verify('块菜单执行时复核目标，剪切等复制成功 · ' + scenario, async page => {
    const result = await page.evaluate(async scenario => {
      const { editor, files, contentEl, setMode } = window.__it
      const { createDocumentMenus } = await import('/src/documentMenus.ts')
      const { t } = await import('/src/i18n.ts')
      const menus = createDocumentMenus({ editor, files, contentEl })
      const path = '/review/menu.md'
      files.loadSession(path, 'one\n\ntwo')
      await setMode('edit')
      await editor.render()
      const block = editor.getSession().blocks[0]
      const opened = menus.openBlockMenu(editor.getBlockElement(block.id), 5, 10)
      const cut = scenario.startsWith('cut-')
      const label = t(cut ? 'menuCutBlock' : 'menuDeleteBlock')
      const button = [...document.querySelectorAll('.context-item')].find(b => b.firstChild.textContent === label)
      const gate = Promise.withResolvers()
      const copies = []
      navigator.clipboard.writeText = text => { copies.push(text); return gate.promise }
      document.execCommand = () => false
      if (cut) button.click()
      const pending = editor.allRawText()
      if (scenario.endsWith('reopen')) files.loadSession(path, 'new\n\nfile')
      if (scenario.endsWith('read')) await setMode('read')
      if (scenario === 'cut-edit') editor.operations.setBlockRaw(block, 'edited')
      if (!cut) button.click()
      else if (scenario === 'cut-failed') gate.reject(new Error('denied'))
      else gate.resolve()
      await new Promise(resolve => setTimeout(resolve, 0))
      const after = editor.allRawText()
      return [opened, copies, pending, after, editor.undo(), editor.allRawText()]
    }, scenario)
    const original = 'one\n\ntwo'
    const expected = scenario.endsWith('reopen') ? 'new\n\nfile' : scenario === 'cut-edit' ? 'edited\n\ntwo' : original
    const deleted = scenario === 'cut-ok'
    assert.deepEqual(result, [true, scenario.startsWith('cut-') ? ['one'] : [], original,
      deleted ? 'two' : expected, deleted, expected])
  })
}

await verify('阅读档右键任务复选框只勾选目标任务，保留重复项和行尾', async page => {
  const result = await page.evaluate(async () => {
    const { editor, files, contentEl, setMode } = window.__it
    const { createDocumentMenus } = await import('/src/documentMenus.ts')
    const { t } = await import('/src/i18n.ts')
    files.loadSession('/review/tasks.md', '- [ ] item\r\n- [ ] item\r\n')
    await setMode('read')
    await editor.render()
    const menus = createDocumentMenus({ editor, files, contentEl })
    const box = contentEl.querySelectorAll('li.task input')[1]
    menus.onContextMenu({ target: box, preventDefault() {} })
    const items = [...document.querySelectorAll('.context-item')]
    const labels = items.map(item => item.firstChild.textContent)
    items.find(item => item.firstChild.textContent === t('menuCheck'))?.click()
    return [labels.join() === [t('menuCheck'), t('menuCopyText')].join(), editor.file.captureDraft()]
  })
  assert.deepEqual(result, [true, '- [ ] item\r\n- [x] item\r\n'])
})

for (const scenario of ['success', 'moved', 'edited', 'detached', 'readonly', 'blur']) {
  await verify('表单粘贴只提交到原输入框与原选区 · ' + scenario, async page => {
    const result = await page.evaluate(async scenario => {
      const { editor, files, contentEl } = window.__it
      const { createDocumentMenus } = await import('/src/documentMenus.ts')
      const { t } = await import('/src/i18n.ts')
      const field = document.createElement('textarea')
      document.body.append(field)
      field.value = 'abc'
      field.focus()
      field.setSelectionRange(1, 2)
      let events = 0
      field.addEventListener('input', () => events++)
      const gate = Promise.withResolvers()
      navigator.clipboard.readText = () => gate.promise
      const menus = createDocumentMenus({ editor, files, contentEl })
      menus.onContextMenu({ target: field, preventDefault() {} })
      const items = [...document.querySelectorAll('.context-item')]
      items.find(item => item.firstChild.textContent === t('menuPaste')).click()
      if (scenario === 'moved') field.setSelectionRange(2, 3)
      if (scenario === 'edited') field.value = 'new'
      if (scenario === 'detached') field.remove()
      if (scenario === 'readonly') field.readOnly = true
      if (scenario === 'blur') document.body.appendChild(document.createElement('input')).focus()
      gate.resolve('x')
      await new Promise(resolve => setTimeout(resolve, 0))
      return [field.value, events]
    }, scenario)
    assert.deepEqual(result, scenario === 'success' ? ['axc', 1] : [scenario === 'edited' ? 'new' : 'abc', 0])
  })
}

await verify('表格菜单弹窗打开后切回阅读档，确认时不写回', async page => {
  const result = await page.evaluate(async () => {
    const { editor, files, contentEl, setMode } = window.__it
    const { createDocumentMenus } = await import('/src/documentMenus.ts')
    const { t } = await import('/src/i18n.ts')
    const raw = '| a | b |\n|---|---|\n| 1 | 2 |'
    files.loadSession('/review/table.md', raw)
    await setMode('edit')
    await editor.render()
    const menus = createDocumentMenus({ editor, files, contentEl })
    menus.onContextMenu({ target: contentEl.querySelector('td'), preventDefault() {} })
    const items = [...document.querySelectorAll('.context-item')]
    items.find(item => item.firstChild.textContent === t('menuEditTable')).click()
    const card = document.querySelector('.table-editor-card')
    const field = card.querySelector('textarea')
    field.value = 'late'
    field.dispatchEvent(new Event('input'))
    await setMode('read')
    card.querySelector('.modal-header .btn-primary').click()
    return [editor.allRawText() === raw, editor.file.state().revision, editor.undo()]
  })
  assert.deepEqual(result, [true, 0, false])
})

await verify('旧文件菜单不能关闭同路径重开的文档，按钮再点击可收起', async page => {
  const result = await page.evaluate(async () => {
    const { editor, files, contentEl } = window.__it
    const { createDocumentMenus } = await import('/src/documentMenus.ts')
    const { t } = await import('/src/i18n.ts')
    let closes = 0
    const menus = createDocumentMenus({ editor, contentEl, files: {
      ...files, currentDiskPath: () => '/review/a.md', closeFile: () => { closes++ },
    } })
    files.loadSession('/review/a.md', 'one')
    const btn = document.body.appendChild(document.createElement('button'))
    menus.openFileMenu(btn)
    menus.openFileMenu(btn)
    const closed = !document.querySelector('.context-menu')
    menus.openFileMenu(btn)
    const items = [...document.querySelectorAll('.context-item')]
    const close = items.find(b => b.firstChild.textContent === t('menuCloseFile'))
    files.loadSession('/review/a.md', 'two')
    close.click()
    return [closed, closes]
  })
  assert.deepEqual(result, [true, 0])
})

await verify('图片菜单切回阅读档后拒绝旧删除操作，新的菜单仍可查看原图', async page => {
  const result = await page.evaluate(async () => {
    const { editor, files, contentEl, setMode } = window.__it
    const { createDocumentMenus } = await import('/src/documentMenus.ts')
    const { createImageController } = await import('/src/imageController.ts')
    const { t } = await import('/src/i18n.ts')
    files.loadSession('/review/img.md', '![old](a.png)\n\nend')
    await setMode('edit')
    await editor.render()
    const { imageMenuItems } = createImageController({ editor })
    const menus = createDocumentMenus({ editor, files, contentEl, imageMenuItems })
    const open = () => {
      menus.onContextMenu({ target: contentEl.querySelector('img'), preventDefault() {} })
      return [...document.querySelectorAll('.context-item')]
    }
    const remove = open().find(b => b.firstChild.textContent === t('imageDelete'))
    await setMode('read')
    remove.click()
    const labels = open().map(b => b.firstChild.textContent)
    return [editor.file.state().revision, labels.includes(t('imageView')), labels.includes(t('imageDelete'))]
  })
  assert.deepEqual(result, [0, true, false])
})

await verify('右键打开文内链接按当前正文跳转，不调用外部浏览器', async page => {
  const result = await page.evaluate(async () => {
    const { editor, files, contentEl } = window.__it
    const { createDocumentMenus } = await import('/src/documentMenus.ts')
    const { t } = await import('/src/i18n.ts')
    files.loadSession('/review/anchor.md', '[link](#chapter)\n\n# Chapter')
    await editor.render()
    let scrolled = 0
    contentEl.querySelector('h1').scrollIntoView = () => { scrolled++ }
    const menus = createDocumentMenus({ editor, files, contentEl })
    menus.onContextMenu({ target: contentEl.querySelector('a'), preventDefault() {} })
    const items = [...document.querySelectorAll('.context-item')]
    items.find(b => b.firstChild.textContent === t('menuOpenLink')).click()
    return scrolled
  })
  assert.equal(result, 1)
})

for (const scenario of ['large', 'source', 'block', 'reopen', 'selection', 'edit']) {
  await verify('编辑器菜单粘贴只写入发起时的文档和选区 · ' + scenario, async page => {
    const result = await page.evaluate(async scenario => {
      const { editor, files, contentEl, setMode } = window.__it
      const { createDocumentMenus } = await import('/src/documentMenus.ts')
      const { t } = await import('/src/i18n.ts')
      const menus = createDocumentMenus({ editor, files, contentEl })
      const gate = Promise.withResolvers()
      let reads = 0
      navigator.clipboard.readText = () => { reads++; return gate.promise }
      const path = '/review/paste.md'
      files.loadSession(path, 'abc', 1, scenario === 'large' ? 22_000_000 : undefined)
      if (scenario === 'block') {
        await setMode('edit')
        editor.focusBlock(editor.getSession().blocks[0].id)
      } else await setMode('source')
      const view = editor.getCmView()
      view.dispatch({ selection: { anchor: 1, head: 2 } })
      menus.onContextMenu({ target: contentEl.querySelector('.cm-content'), preventDefault() {} })
      const items = [...document.querySelectorAll('.context-item')]
      items.find(item => item.firstChild.textContent === t('menuPaste')).click()
      if (scenario === 'reopen') files.loadSession(path, 'new', 1)
      if (scenario === 'selection') view.dispatch({ selection: { anchor: 3 } })
      if (scenario === 'edit') view.dispatch({ changes: { from: 3, insert: '!' } })
      gate.resolve(['selection', 'edit', 'reopen'].includes(scenario) ? 'x' : 'x\r\ny')
      await new Promise(resolve => setTimeout(resolve, 0))
      return [reads, editor.allRawText(), editor.file.state().dirty, editor.getCmView()?.state.selection.main.head]
    }, scenario)
    if (scenario === 'edit') assert.deepEqual(result, [1, 'abc!', true, 2])
    else if (scenario === 'reopen') assert.deepEqual(result, [1, 'new', false, 0])
    else if (scenario === 'selection') assert.deepEqual(result, [1, 'abc', false, 3])
    else assert.deepEqual(result, [1, 'ax\nyc', true, 4])
  })
}

await verify('重置编辑器释放所有正文节点和大文件统计，空态不再被迟到的绘制覆盖', async page => {
  const result = await page.evaluate(async () => {
    const { editor, contentEl, setMode } = window.__it
    const counts = []
    for (const mode of ['edit', 'source', 'large']) {
      editor.file.loadSession('/review/a.md', '旧正文', 1, mode === 'large' ? 22_000_000 : undefined)
      if (mode !== 'large') await setMode(mode)
      await editor.render()
      const drawing = editor.render()
      editor.file.resetDocument()
      counts.push(contentEl.childElementCount)
      contentEl.textContent = '空态'
      await drawing
      await editor.render()
      counts.push(contentEl.textContent)
    }
    return [counts, editor.getLargeInfo(), editor.file.state().path, !!document.querySelector('.large-file-bar')]
  })
  assert.deepEqual(result, [[0, '空态', 0, '空态', 0, '空态'], { bytes: 0, totalLines: 0, words: null }, null, false])
})

await verify('已卸载的源码和大文件滚动容器不能再触发新文件的阅读位置记录', async page => {
  const result = await page.evaluate(async () => {
    const { editor, setMode } = window.__it
    let records = 0
    const detach = editor.subscribeView({
      onModeChange() {}, onDirty() {}, refreshOutline() {}, resetOutline() {}, renderOutline() {},
      restoreReadingPosition() {}, scheduleRecordPosition() { records++ }, onStatus() {},
    })
    editor.file.loadSession('/review/a.md', '甲')
    await setMode('source')
    const first = editor.activeScroller()
    first.dispatchEvent(new Event('scroll'))
    await setMode('edit')
    editor.file.loadSession('/review/b.md', '乙', 1, 22_000_000)
    const second = editor.activeScroller()
    second.dispatchEvent(new Event('scroll'))
    editor.file.loadSession('/review/c.md', '丙')
    const before = records
    for (const old of [first, second]) old.dispatchEvent(new Event('scroll'))
    detach()
    return [before, records]
  })
  assert.deepEqual(result, [2, 2])
})

await verify('源码档恢复混合行尾草稿时，变更通知与随后保存读到同一份原文', async page => {
  const result = await page.evaluate(async () => {
    const { editor, setMode } = window.__it
    editor.file.loadSession('/review/mixed.md', '\uFEFF甲\r\n乙\n丙')
    await setMode('source')
    const events = []
    const detach = editor.file.onContentChange(() => events.push(editor.file.captureDraft()))
    const restored = editor.file.restoreDraft('\uFEFF修改\n乙\r\n丙')
    detach()
    const saved = editor.file.captureSave().content
    await setMode('edit')
    return [restored, events, saved, editor.file.captureDraft()]
  })
  const draft = '\uFEFF修改\n乙\r\n丙'
  assert.deepEqual(result, [true, [draft], draft, draft])
})

await verify('恢复阅读位置时重开同路径，旧首屏不能接着向新会话追加尾部', async page => {
  const result = await page.evaluate(async () => {
    const { editor } = window.__it
    const path = '/review/reopen.md'
    const detach = editor.subscribeView({
      onModeChange() {}, onDirty() {}, refreshOutline() {}, resetOutline() {}, renderOutline() {},
      scheduleRecordPosition() {}, onStatus() {},
      restoreReadingPosition() {
        detach()
        editor.file.loadSession(path, '新正文')
      },
    })
    editor.file.loadSession(path, ('旧'.repeat(300) + '\n\n').repeat(400))
    await editor.render()
    editor.operations.appendImageParagraph('![](a.png)')
    const saved = editor.file.captureSave().content
    return [saved.includes('旧'), saved.startsWith('新正文'), saved.endsWith('![](a.png)')]
  })
  assert.deepEqual(result, [false, true, true])
})

await verify('同路径重开与更换滚动容器后，旧阅读位置任务不能覆盖当前视图', async page => {
  const result = await page.evaluate(async () => {
    const { createReadingPositionController } = await import('/src/readingPositionController.ts')
    const path = '/review/position.md'
    const key = 'lector-positions'
    localStorage.setItem(key, JSON.stringify({ [path]: { top: 300, length: 1000, at: 1 } }))
    const scroller = () => {
      const el = document.createElement('div')
      Object.defineProperty(el, 'scrollTop', { value: 0, writable: true })
      Object.defineProperty(el, 'scrollHeight', { value: 2000 })
      return el
    }
    let current = scroller()
    let restored = 0
    const positions = createReadingPositionController({
      getPath: () => path, getScroller: () => current, onRestore: () => restored++,
    })
    positions.restoreReadingPosition()
    positions.restoreReadingPosition()
    await new Promise(resolve => requestAnimationFrame(resolve))
    positions.scheduleRecordPosition()
    current = scroller()
    await new Promise(resolve => setTimeout(resolve, 450))
    return [restored, JSON.parse(localStorage.getItem(key))[path]?.top]
  })
  assert.deepEqual(result, [1, 300])
})

await verify('结算块内输入时重开文件，保存和切档不再继续使用旧会话', async page => {
  const result = await page.evaluate(async () => {
    const { editor, setMode, contentEl } = window.__it
    let mounted
    async function setup() {
      editor.file.loadSession('/old.md', '旧文件')
      await setMode('edit')
      await editor.render()
      editor.focusBlock(editor.getSession().blocks[0].id)
      const detach = editor.subscribeView({
        onModeChange() {}, refreshOutline() {}, resetOutline() {}, renderOutline() {},
        restoreReadingPosition() {}, scheduleRecordPosition() {}, onStatus() {},
        onDirty() {
          detach()
          editor.file.loadSession('/new.md', '新文件')
          mounted = editor.getCmView()
          editor.insertImageMarkdownAtCaret('插入')
        },
      })
    }
    await setup()
    const skip = editor.file.captureSave() === null
    await setup()
    await setMode('source')
    const undo = editor.undo()
    return [skip, mounted === editor.getCmView(), editor.file.state().path, contentEl.querySelectorAll('.source-doc-host').length,
      undo, editor.allRawText()]
  })
  assert.deepEqual(result, [true, true, '/new.md', 1, true, '新文件'])
})

await verify('分片收尾保留正在编辑的缩进块和撤销历史，其他附录正常拆开', async page => {
  const raw = '\uFEFF    ## 甲\r\n\r\n' + ('正文'.repeat(250) + '\r\n\r\n').repeat(250) + '    ## 乙'
  await page.evaluate(async raw => {
    const { editor, files, setMode } = window.__it
    await setMode('edit')
    files.loadSession('/review/appendix.md', raw)
    const { blocks } = editor.getSession()
    if (blocks[0].kind !== 'code' || blocks.at(-1).kind !== 'pending') throw Error('未进入分片解析')
    editor.focusBlock(blocks[0].id, { mode: 'end' })
    const view = editor.getCmView()
    window.initialView = view
    const pos = view.state.doc.length
    view.dispatch({ changes: { from: pos, insert: '改' }, selection: { anchor: pos + 1 } })
  }, raw)
  await page.waitForFunction(() => !window.__it.editor.getSession().blocks.some(b => b.kind === 'pending'),
    null, { timeout: 6000 })
  const result = await page.evaluate(async raw => {
    const { editor } = window.__it
    await editor.render()
    const { blocks, originals, focusedId } = editor.getSession()
    const view = editor.getCmView()
    return [blocks[0].id === focusedId, view === window.initialView, view?.dom.isConnected,
      blocks.at(-1).kind, originals.size === blocks.length,
      editor.file.captureSave().content === raw.replace('甲', '甲改'), editor.undo(),
      editor.file.captureSave().content === raw]
  }, raw)
  assert.deepEqual(result, [true, true, true, 'heading', true, true, true, true])
})

await verify('分片完成的大纲通知里重开文档，旧收尾不重复发布新文档状态', async page => {
  await page.evaluate(() => {
    const { editor } = window.__it
    const path = '/review/complete.md'
    editor.file.loadSession(path, ('正文'.repeat(250) + '\n\n').repeat(250))
    const session = editor.getSession()
    const id = session.sessionId
    window.newDirty = 0
    editor.subscribeView({
      onModeChange() {}, resetOutline() {}, refreshOutline() {}, onStatus() {},
      restoreReadingPosition() {}, scheduleRecordPosition() {},
      onDirty() { if (session.sessionId !== id) window.newDirty++ },
      renderOutline() {
        if (session.sessionId === id && !session.blocks.some(b => b.kind === 'pending')) {
          editor.file.loadSession(path, '新文档')
        }
      },
    })
  })
  await page.waitForFunction(() => window.newDirty > 0, null, { timeout: 6000 })
  assert.deepEqual(await page.evaluate(() => [window.newDirty, window.__it.editor.allRawText()]), [1, '新文档'])
})

await verify('长文连续重画后切源码档，原样切回只恢复一次尾部解析', async page => {
  // 文末定义会让第二遍解析替换文首的引用块，页面也必须保持原顺序。
  const raw = '[文首][link]\n\n' + ('## 标题\n\n' + '正文'.repeat(240) + '\n\n').repeat(300)
    + '[link]: https://example.com/\n'
  const paused = await page.evaluate(async raw => {
    const { editor, files, contentEl, setMode } = window.__it
    files.loadSession('/review/tail.md', raw)
    const before = editor.getSession().blocks.length
    await Promise.all([editor.render(), editor.render(), setMode('source')])
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    const blocks = editor.getSession().blocks
    return [blocks.length === before, blocks.at(-1)?.kind, contentEl.querySelectorAll(':scope > .block').length]
  }, raw)
  assert.deepEqual(paused, [true, 'pending', 0])
  await page.evaluate(() => window.__it.setMode('read'))
  await page.waitForFunction(() => !window.__it.editor.getSession().blocks.some(b => b.kind === 'pending'),
    null, { timeout: 6000 })
  const finished = await page.evaluate(async raw => {
    const { editor, contentEl, files, saveCalls } = window.__it
    const nodes = contentEl.querySelectorAll(':scope > .block')
    const { blocks, dirty } = editor.getSession()
    const ordered = nodes.length === blocks.length && blocks.every((b, i) => editor.getBlockElement(b.id) === nodes[i])
    const first = nodes[0]?.querySelector('a')?.textContent
    await files.persistToDisk(true)
    return { ordered, first, dirty, identical: saveCalls[0]?.text === raw }
  }, raw)
  assert.deepEqual(finished, { ordered: true, first: '文首', dirty: false, identical: true })
})

await verify('文末定义触发重排时保留正在输入的 CM、选区和原文件编码', async page => {
  const para = '这一段测试内容。'.repeat(75) + '\r\n\r\n'
  const raw = '\uFEFF[开头][link]\r\n\r\n' + para.repeat(40) + '编辑中\r\n\r\n'
    + para.repeat(260) + '[link]: https://example.com/\r\n'
  await page.evaluate(async raw => {
    const { editor, files, setMode } = window.__it
    await setMode('edit')
    files.loadSession('/review/order.md', raw)
    const blocks = editor.getSession().blocks
    if (!blocks.some(b => b.kind === 'pending')) throw Error('文档没有进入分片解析')
    editor.focusBlock(blocks.find(b => b.raw === '编辑中').id, { mode: 'end' })
    const view = editor.getCmView()
    window.initialView = view
    const pos = view.state.doc.length
    view.dispatch({ changes: { from: pos, insert: '!' }, selection: { anchor: pos + 1 } })
  }, raw)
  await page.waitForFunction(() => !window.__it.editor.getSession().blocks.some(b => b.kind === 'pending'),
    null, { timeout: 6000 })
  const state = await page.evaluate(async expected => {
    const { editor, files, saveCalls } = window.__it
    await files.persistToDisk()
    const view = editor.getCmView()
    return [view === window.initialView, view.state.selection.main.head, saveCalls[0].text === expected]
  }, raw.replace('编辑中', '编辑中!'))
  assert.deepEqual(state, [true, 4, true])
})

await verify('屏外挂载尚未结束就换文件，迟到的块和预览不会混入新文档', async page => {
  await page.evaluate(async () => {
    const { editor, files } = window.__it
    files.loadSession('/review/old.md', '旧文档\n\n'.repeat(1600))
    const pending = editor.render()
    files.loadSession('/review/new.md', '新文档')
    await pending
    await editor.render()
  })
  await page.waitForFunction(() => window.__it.contentEl.classList.contains('blocks-cv'), null, { timeout: 5000 })
  const result = await page.evaluate(() => {
    const { editor, contentEl } = window.__it
    return [editor.allRawText(), contentEl.querySelectorAll(':scope > .block').length, contentEl.textContent]
  })
  assert.deepEqual(result, ['新文档', 1, '新文档'])
})

await verify('方向键跨块的延迟聚焦不能落进复用同一块 id 的新文档', async page => {
  const result = await page.evaluate(async () => {
    const { editor, files, setMode } = window.__it
    await setMode('edit')
    files.loadSession('/review/first.md', 'aa\n\nbb')
    await editor.render()
    const first = editor.getSession().blocks[0]
    editor.focusBlock(first.id, { mode: 'end' })
    const right = () => {
      const view = editor.getCmView()
      const { doc, selection } = view.state
      if (!selection.main.empty || selection.main.head !== doc.length) throw Error('按键前光标未到段尾')
      const key = new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true })
      view.contentDOM.dispatchEvent(key)
      return key.defaultPrevented
    }
    const scheduled = right()
    files.loadSession('/review/second.md', 'cc\n\ndd')
    await editor.render()
    editor.focusBlock(first.id, { mode: 'end' })
    const nextTask = () => new Promise(resolve => setTimeout(resolve, 0))
    await nextTask()
    const before = editor.getCmView().state.doc.toString()
    const moved = right()
    await nextTask()
    const view = editor.getCmView()
    return [scheduled, before, moved, view.state.doc.toString(), view.state.selection.main.head, view.hasFocus]
  })
  assert.deepEqual(result, [true, 'cc', true, 'dd', 0, true])
})

await verify('任务勾选、撤销和重做各发布一次完整正文，重复勾选不产生历史', async page => {
  const result = await page.evaluate(() => {
    const { editor, files } = window.__it
    files.loadSession('/review/task.md', '- [ ] one')
    const list = editor.getSession().blocks[0]
    const events = []
    editor.file.onContentChange(() => events.push([editor.file.state().revision, editor.file.captureDraft()]))
    editor.operations.toggleTaskItem(list, 0, true)
    editor.operations.toggleTaskItem(list, 0, true)
    return [editor.undo(), editor.redo(), events]
  })
  assert.deepEqual(result, [true, true, [[1, '- [x] one'], [2, '- [ ] one'], [3, '- [x] one']]])
})

await verify('任务勾选通知中重开文档，旧撤销不能进入新会话', async page => {
  const result = await page.evaluate(() => {
    const { editor, files } = window.__it
    const path = '/review/same.md'
    files.loadSession(path, '- [ ] a')
    const stop = editor.file.onContentChange(() => {
      stop()
      files.loadSession(path, '- [ ] b')
    })
    editor.operations.toggleTaskItem(editor.getSession().blocks[0], 0, true)
    return [editor.undo(), editor.redo(), editor.allRawText(), editor.file.state().revision]
  })
  assert.deepEqual(result, [false, false, '- [ ] b', 0])
})

await verify('表格弹窗返回时重开同路径，不能改写、聚焦或污染新文档历史', async page => {
  const result = await page.evaluate(async () => {
    const { editor, files, setMode } = window.__it
    await setMode('edit')
    const path = '/review/table.md'
    files.loadSession(path, '| A | B |\n|---|---|\n| 1 | 2 |')
    editor.operations.openTableForBlock(editor.getSession().blocks[0])
    const card = document.querySelector('.table-editor-card')
    const field = card.querySelector('textarea')
    field.value = 'stale'
    field.dispatchEvent(new Event('input'))
    files.loadSession(path, 'new')
    card.querySelector('.modal-header .btn-ghost').click()
    await editor.render()
    return [editor.file.state().revision, editor.getSession().focusedId, editor.undo(), editor.allRawText()]
  })
  assert.deepEqual(result, [0, null, false, 'new'])
})

await verify('拆段和合段都可撤销重做，焦点、磁盘字节和脏状态同步恢复', async page => {
  const result = await page.evaluate(async () => {
    const { editor, files, setMode, saveCalls } = window.__it
    files.loadSession('/review/split.md', '\uFEFF甲\r\n\r\n乙')
    await setMode('edit')
    await editor.render()
    const first = editor.getSession().blocks[0]
    editor.focusBlock(first.id, { mode: 'end' })
    const events = []
    editor.file.onContentChange(() => events.push(editor.file.state().revision))
    const states = []
    const record = async ok => {
      await editor.render()
      const view = editor.getCmView()
      states.push([ok, editor.file.captureDraft(), editor.file.state().dirty,
        view?.state.doc.toString(), view?.state.selection.main.head])
    }
    await record(editor.operations.splitBlock(first, editor.getCmView()))
    await record(editor.undo())
    await record(editor.redo())
    await files.persistToDisk()
    const empty = editor.getSession().blocks.find(b => b.id === editor.getSession().focusedId)
    await record(editor.operations.mergeBlock(empty, editor.getCmView()))
    await record(editor.undo())
    await record(editor.redo())
    await files.persistToDisk()
    return [states, saveCalls.map(c => c.text), events]
  })
  const before = '\uFEFF甲\r\n\r\n乙'
  const after = '\uFEFF甲\r\n\r\n\r\n\r\n乙'
  assert.deepEqual(result, [[
    [true, after, true, '', 0], [true, before, false, '甲', 1], [true, after, true, '', 0],
    [true, before, true, '甲', 1], [true, after, false, '', 0], [true, before, true, '甲', 1],
  ], [after, before], [1, 2, 3, 3, 4, 5, 6, 6]])
})

await verify('空文件首段退格仍保留可输入的编辑器', async page => {
  const result = await page.evaluate(async () => {
    const { editor, files } = window.__it
    files.loadSession('/review/empty.md', '')
    await editor.render()
    const first = editor.getSession().blocks[0]
    editor.focusBlock(first.id)
    const view = editor.getCmView()
    const merged = editor.operations.mergeBlock(first, view)
    await editor.render()
    return [merged, editor.getCmView() === view, editor.file.state().revision, editor.getSession().blocks.length]
  })
  assert.deepEqual(result, [false, true, 0, 1])
})

await verify('表格编辑完成后每步只通知一次，撤销恢复原有空格和行尾', async page => {
  const result = await page.evaluate(async () => {
    const { editor, files } = window.__it
    const raw = '| A | B |\r\n|---|---|\r\n| 1 | 2 |\r\n'
    files.loadSession('/review/table.md', raw)
    const snapshots = []
    editor.file.onContentChange(() => snapshots.push(editor.file.captureDraft()))
    editor.operations.openTableForBlock(editor.getSession().blocks[0])
    const card = document.querySelector('.table-editor-card')
    const field = card.querySelector('textarea')
    field.value = 'edited'
    field.dispatchEvent(new Event('input'))
    card.querySelector('.modal-header .btn-primary').click()
    const changed = editor.file.captureDraft()
    const undo = editor.undo()
    const clean = !editor.file.state().dirty
    const redo = editor.redo()
    return [changed.includes('edited'), undo, clean, redo, snapshots.length,
      snapshots[0] === changed, snapshots[1] === raw, snapshots[2] === changed]
  })
  assert.deepEqual(result, [true, true, true, true, 3, true, true, true])
})

for (const stale of [false, true]) {
  await verify(stale ? '编辑描述期间替换图片，旧对话框不能修改新图片' : '图片描述修改可撤销重做，每步只通知一次', async page => {
    const result = await page.evaluate(async stale => {
      const { editor, files, setMode, contentEl } = window.__it
      const { createImageController } = await import('/src/imageController.ts')
      const { t } = await import('/src/i18n.ts')
      files.loadSession('/review/img.md', '![old](a.png)')
      await setMode('edit')
      await editor.render()
      const events = []
      editor.file.onContentChange(() => events.push(editor.file.captureDraft()))
      const images = createImageController({ editor })
      const block = contentEl.querySelector('.block')
      const img = block.querySelector('img') ?? block.appendChild(document.createElement('img'))
      images.imageMenuItems(img).find(item => item.label === t('imageEditAlt')).run()
      document.querySelector('.dialog-input').value = 'new'
      if (stale) editor.replaceInDocument('a.png', 'b.png')
      document.querySelector('.dialog-card .btn-primary').click()
      await Promise.resolve()
      return [editor.undo(), editor.redo(), events]
    }, stale)
    if (stale) assert.deepEqual(result, [false, false, ['![old](b.png)']])
    else assert.deepEqual(result, [true, true, ['![new](a.png)', '![old](a.png)', '![new](a.png)']])
  })
}

await verify('图片缓存按会话隔离，同路径重开或换目录都重新落盘', async page => {
  const result = await page.evaluate(async () => {
    const { editor, files } = window.__it
    const { createImageController } = await import('/src/imageController.ts')
    const paths = []
    const images = createImageController({ editor, io: {
      detectEnv: () => 'shell',
      async saveImage(path) {
        paths.push(path)
        return { relative_path: 'images/' + paths.length + '.png', abs_path: null }
      },
    } })
    const file = new File(['a'], 'test.png')
    const texts = []
    for (const path of ['/one/a.md', '/one/a.md', '/two/b.md']) {
      files.loadSession(path, 'text')
      await images.ingestImageFile(file, file.name)
      await images.ingestImageFile(file, file.name)
      texts.push(editor.allRawText())
    }
    return [paths, texts]
  })
  assert.deepEqual(result, [['/one/a.md', '/one/a.md', '/two/b.md'],
    [1, 2, 3].map(n => 'text\n\n![](images/' + n + '.png)\n\n![](images/' + n + '.png)')])
})

await verify('读取图片时换文档，不能向新文档目录落盘', async page => {
  const result = await page.evaluate(async () => {
    const { editor, files } = window.__it
    const { createImageController } = await import('/src/imageController.ts')
    const calls = []
    const images = createImageController({ editor, io: {
      detectEnv: () => 'shell',
      async saveImage(path) {
        calls.push(path)
        return { relative_path: 'images/test.png', abs_path: null }
      },
    } })
    files.loadSession('/one/a.md', 'one')
    const pending = images.ingestImageFile(new File(['a'], 'a.png'), 'a.png')
    files.loadSession('/two/b.md', 'two')
    await pending
    return [calls, editor.allRawText(), editor.file.state().revision]
  })
  assert.deepEqual(result, [[], 'two', 0])
})

await verify('同路径重开带占位的原文，旧图片任务不替换新会话里的同名占位', async page => {
  const result = await page.evaluate(async () => {
    const { editor, files } = window.__it
    const { createImageController } = await import('/src/imageController.ts')
    const path = '/review/photo.md'
    let before
    const images = createImageController({ editor, io: {
      detectEnv: () => 'shell',
      async saveImage() {
        before = editor.allRawText()
        files.loadSession(path, before)
        return { relative_path: 'images/test.png', abs_path: null }
      },
    } })
    files.loadSession(path, 'one')
    await images.ingestImageFile(new File(['a'], 'a.png'), 'a.png')
    return [before.includes('lector-upload://'), editor.allRawText() === before, editor.file.state().revision]
  })
  assert.deepEqual(result, [true, true, 0])
})

await verify('选图对话框跨会话返回，复用的块 id 不接收旧图片', async page => {
  const result = await page.evaluate(async () => {
    const { editor, files } = window.__it
    const { createImageController } = await import('/src/imageController.ts')
    const path = '/review/photo.md'
    const images = createImageController({ editor, io: {
      detectEnv: () => 'shell',
      async pickImageFiles() {
        files.loadSession(path, 'two')
        return [new File(['a'], 'a.png')]
      },
      async saveImage() { return { relative_path: 'images/test.png', abs_path: null } },
    } })
    files.loadSession(path, 'one')
    await images.pickAndInsert({ type: 'afterBlock', blockId: editor.getSession().blocks[0].id })
    return [editor.allRawText(), editor.file.state().revision]
  })
  assert.deepEqual(result, ['two', 0])
})

await verify('图片落盘期间切到源码档并继续输入，最终地址跟随占位，保留编码', async page => {
  const result = await page.evaluate(async () => {
    const { editor, files, setMode } = window.__it
    const { createImageController } = await import('/src/imageController.ts')
    const images = createImageController({ editor, io: {
      detectEnv: () => 'shell',
      async saveImage() {
        await setMode('source')
        editor.getCmView().dispatch({ changes: { from: 0, insert: 'new ' } })
        return { relative_path: '图片 目录/a.png', abs_path: null }
      },
    } })
    files.loadSession('/review/photo.md', '\uFEFFone\r\n\r\ntwo')
    await images.ingestImageFile(new File(['a'], 'a.png'), 'a.png')
    return editor.file.captureDraft()
  })
  assert.equal(result, '\uFEFFnew one\r\n\r\ntwo\r\n\r\n![](图片%20目录/a.png)')
})

await verify('批量拖图按原顺序插入块后，原生读取期间换文件则停止后续任务', async page => {
  const result = await page.evaluate(async () => {
    const { editor, files } = window.__it
    const { createImageController } = await import('/src/imageController.ts')
    const reads = []
    const images = createImageController({ editor, io: {
      detectEnv: () => 'shell',
      async readBytes(path) {
        reads.push(path)
        if (path === '/c.png') files.loadSession('/two.md', 'new')
        return new TextEncoder().encode(path)
      },
      async saveImage(path, name) { return { relative_path: 'images/' + name, abs_path: null } },
    } })
    files.loadSession('/one.md', 'one\n\ntwo')
    const ref = { type: 'afterBlock', blockId: editor.getSession().blocks[0].id }
    await images.insertFiles(['/a.png', '/b.png'], ref)
    const before = editor.allRawText()
    await images.insertFiles(['/c.png', '/d.png'], ref)
    return [before, reads, editor.allRawText(), editor.file.state().revision]
  })
  assert.deepEqual(result, [
    'one\n\n![](images/a.png)\n\n![](images/b.png)\n\ntwo', ['/a.png', '/b.png', '/c.png'], 'new', 0,
  ])
})

await verify('图片替换编码空格，保留描述和标题，撤销重做各通知一次', async page => {
  const result = await page.evaluate(async () => {
    const { editor, files, setMode, contentEl } = window.__it
    const { createImageController } = await import('/src/imageController.ts')
    const { t } = await import('/src/i18n.ts')
    const images = createImageController({ editor, io: {
      detectEnv: () => 'shell',
      async pickImageFiles() { return [new File(['a'], 'new.png')] },
      async saveImage() { return { relative_path: 'my photos/new.png', abs_path: null } },
    } })
    files.loadSession('/one.md', '![old](a.png "title")')
    await setMode('edit')
    await editor.render()
    const events = []
    let done
    const changed = new Promise(resolve => { done = resolve })
    editor.file.onContentChange(() => { events.push(editor.allRawText()); done() })
    const img = contentEl.querySelector('.block img')
    images.imageMenuItems(img).find(item => item.label === t('imageReplace')).run()
    await Promise.race([changed, new Promise(resolve => setTimeout(resolve, 2000))])
    return [editor.undo(), editor.redo(), events]
  })
  const next = '![old](my%20photos/new.png "title")'
  assert.deepEqual(result, [true, true, [next, '![old](a.png "title")', next]])
})

await verify('延迟插段快捷键不能落到复用同一块 id 的新文档', async page => {
  const result = await page.evaluate(async () => {
    const { editor, files, setMode, contentEl } = window.__it
    const { bindAppEvents } = await import('/src/appBindings.ts')
    const button = () => document.createElement('button')
    const elements = { contentEl, openBtn: button(), saveBtn: button(),
      settingsBtn: button(), appearanceBtn: button(), outlineBtn: button(), fileMoreBtn: button() }
    const stop = bindAppEvents({ editor, files, menus: { onContextMenu() {} },
      chrome: { elements, renderStatus() {}, setStatusActions() { return () => {} } } })
    await setMode('edit')
    const open = async raw => {
      files.loadSession('/review/same.md', raw)
      await editor.render()
      editor.focusBlock(editor.getSession().blocks[0].id)
    }
    const insert = () => {
      const key = new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, shiftKey: true, cancelable: true })
      window.dispatchEvent(key)
      return key.defaultPrevented
    }
    await open('one')
    const first = insert()
    await open('two')
    await new Promise(resolve => setTimeout(resolve, 0))
    const before = editor.allRawText()
    const second = insert()
    await new Promise(resolve => setTimeout(resolve, 0))
    stop()
    return [first, before, second, editor.allRawText(), editor.file.state().revision]
  })
  assert.deepEqual(result, [true, 'two', true, 'two\n\n', 1])
})

await verify('拆段再合并后，原段落仍保留输入历史和光标', async page => {
  const result = await page.evaluate(async () => {
    const { editor, files, setMode } = window.__it
    files.loadSession('/review/split.md', '甲\n\n乙')
    await setMode('edit')
    const first = editor.getSession().blocks[0]
    editor.focusBlock(first.id, { mode: 'pos', pos: 1 })
    const view = editor.getCmView()
    view.dispatch({ changes: { from: 1, insert: '字' }, selection: { anchor: 2 } })
    const split = editor.operations.splitBlock(first, view)
    await editor.render()
    const empty = editor.getSession().blocks.find(b => b.id === editor.getSession().focusedId)
    const merged = editor.operations.mergeBlock(empty, editor.getCmView())
    await editor.render()
    await new Promise(resolve => requestAnimationFrame(resolve))
    const pos = editor.getCmView().state.selection.main.head
    const undo = editor.undo()
    const afterUndo = editor.allRawText()
    const redo = editor.redo()
    return [split, merged, pos, undo, afterUndo, redo, editor.allRawText()]
  })
  assert.deepEqual(result, [true, true, 2, true, '甲\n\n乙', true, '甲字\n\n乙'])
})

await verify('带着块内修改往返源码档，撤销回磁盘原文即判净', async page => {
  const result = await page.evaluate(async () => {
    const { editor, files, setMode } = window.__it
    files.loadSession('/review/unchanged.md', '甲\n\n乙')
    await setMode('edit')
    const block = editor.getSession().blocks[0]
    editor.focusBlock(block.id)
    editor.getCmView().dispatch({ changes: { from: 1, insert: '字' } })
    await setMode('source')
    await setMode('edit')
    editor.focusBlock(block.id)
    const undo = editor.undo()
    const clean = !editor.file.state().dirty
    return [undo, editor.allRawText(), clean, editor.redo(), editor.file.state().dirty]
  })
  assert.deepEqual(result, [true, '甲\n\n乙', true, true, true])
})

await verify('源码改动重建块表后，在块档改回磁盘原文清除脏标记并恢复保存基线', async page => {
  const result = await page.evaluate(async () => {
    const { editor, files, setMode } = window.__it
    files.loadSession('/review/rebuilt.md', '\uFEFF甲\r\n\r\n乙')
    await setMode('source')
    editor.replaceInDocument('甲', '增加')
    await setMode('edit')
    const dirty = editor.file.state().dirty
    editor.replaceInDocument('增加', '甲')
    const s = editor.getSession()
    const restored = [s.dirty, s.structuralDirty, s.blocks.every(b => !b.dirty && s.originals.get(b.id) === b.raw)]
    editor.replaceInDocument('甲', '增加')
    return [dirty, restored, s.dirty, editor.file.captureSave().content]
  })
  assert.deepEqual(result, [true, [false, false, true], true, '\uFEFF增加\r\n\r\n乙'])
})

await verify('块删除撤销与重做的脏标记跟随实际正文', async page => {
  const result = await page.evaluate(async () => {
    const { editor, files, setMode } = window.__it
    files.loadSession('/review/structure.md', '甲\n\n乙')
    await setMode('edit')
    editor.operations.deleteBlock(editor.getSession().blocks[0].id)
    const deleted = editor.file.state().dirty
    editor.undo()
    const restored = editor.file.state().dirty
    editor.redo()
    return [deleted, restored, editor.file.state().dirty, editor.allRawText()]
  })
  assert.deepEqual(result, [true, false, true, '乙'])
})

await verify('插入段落并保存后撤销，再次普通保存要写出撤销结果', async page => {
  const result = await page.evaluate(async () => {
    const { editor, files, setMode, saveCalls } = window.__it
    files.loadSession('/review/saved-insert.md', '\uFEFF甲\r\n\r\n乙')
    await setMode('edit')
    editor.operations.insertParagraphAfter(editor.getSession().blocks[0].id)
    await editor.render()
    await files.persistToDisk()
    const undo = editor.undo()
    const dirty = editor.file.state().dirty
    await files.persistToDisk()
    return [undo, dirty, saveCalls.map(c => c.text), editor.file.state().dirty]
  })
  assert.deepEqual(result, [true, true, ['\uFEFF甲\r\n\r\n\r\n\r\n乙', '\uFEFF甲\r\n\r\n乙'], false])
})

await verify('空白文件首帧前插入段落，输入应落在新段落', async page => {
  const result = await page.evaluate(async () => {
    const { editor, files } = window.__it
    files.loadSession('/review/empty.md', '')
    const session = editor.getSession()
    editor.operations.insertParagraphAfter(session.blocks[0].id)
    const inserted = session.blocks.at(-1).id
    await new Promise(resolve => requestAnimationFrame(resolve))
    editor.getCmView().dispatch({ changes: { from: 0, insert: '新段' } })
    return [session.focusedId === inserted, editor.file.captureSave().content]
  })
  assert.deepEqual(result, [true, '\n\n新段'])
})

await verify('从源码档打开空白文件直接进入块编辑，不临时挂载整篇编辑器', async page => {
  const result = await page.evaluate(async () => {
    const { editor, files, setMode, contentEl } = window.__it
    files.loadSession('/review/previous.md', '旧文档')
    await setMode('source')
    const observer = new MutationObserver(() => {})
    observer.observe(contentEl, { childList: true })
    files.loadSession('/review/empty.md', '\uFEFF\r\n')
    const transient = observer.takeRecords().some(record =>
      [...record.addedNodes].some(node => node.classList?.contains('source-doc-host')))
    observer.disconnect()
    await new Promise(resolve => requestAnimationFrame(resolve))
    return [transient, editor.getViewMode(), contentEl.querySelectorAll('.cm-editor').length,
      editor.getCmView()?.hasFocus, editor.file.captureSave().content, editor.file.state().dirty]
  })
  assert.deepEqual(result, [false, 'edit', 1, true, '\uFEFF\r\n', false])
})

await verify('空白文件首屏前切回阅读档不挂载编辑器', async page => {
  const result = await page.evaluate(async () => {
    const { editor, files, setMode } = window.__it
    files.loadSession('/review/empty.md', '')
    await setMode('read')
    await new Promise(resolve => requestAnimationFrame(resolve))
    return [editor.getViewMode(), editor.getCmView() === null, editor.getSession().focusedId]
  })
  assert.deepEqual(result, ['read', true, null])
})

await verify('只有空白的文件可直接输入，未编辑时保留 BOM 和原换行', async page => {
  const result = await page.evaluate(async () => {
    const { editor, files } = window.__it
    files.loadSession('/review/space.md', '\uFEFF  \r\n')
    await editor.render()
    await new Promise(resolve => requestAnimationFrame(resolve))
    const view = editor.getCmView()
    const before = [editor.file.captureSave().content, editor.file.state().dirty]
    view?.dispatch({ changes: { from: 0, insert: '甲' } })
    return [before, !!view, editor.file.captureSave().content, editor.file.state().dirty]
  })
  assert.deepEqual(result, [['\uFEFF  \r\n', false], true, '\uFEFF甲  \r\n', true])
})

await verify('源码档改动尾段后，首段继续沿用原有的块内撤销与重做', async page => {
  const result = await page.evaluate(async () => {
    const { editor, files, setMode } = window.__it
    files.loadSession('/review/roundtrip.md', '甲\n\n乙')
    await setMode('edit')
    const first = editor.getSession().blocks[0].id
    editor.focusBlock(first)
    editor.getCmView().dispatch({ changes: { from: 1, insert: '字' } })
    await setMode('source')
    const source = editor.getCmView()
    source.dispatch({ changes: { from: source.state.doc.length, insert: '文' } })
    await setMode('edit')
    editor.focusBlock(first)
    const undo = editor.undo()
    const afterUndo = editor.allRawText()
    return [undo, afterUndo, editor.redo(), editor.allRawText()]
  })
  assert.deepEqual(result, [true, '甲\n\n乙文', true, '甲字\n\n乙文'])
})

await verify('切档快照重建块表后不再重放旧删除，存盘保留 BOM 和 CRLF', async page => {
  const result = await page.evaluate(async () => {
    const { editor, files, setMode, saveCalls } = window.__it
    files.loadSession('/review/undo.md', '\uFEFF甲\r\n\r\n乙\r\n\r\n丙')
    await setMode('source')
    const source = editor.getCmView()
    source.dispatch({ changes: { from: 1, insert: '字' } })
    await setMode('edit')
    editor.operations.deleteBlock(editor.getSession().blocks[0].id)
    const texts = [editor.allRawText()]
    for (const step of [editor.undo, editor.undo, editor.redo]) {
      if (!step()) throw Error('历史提前耗尽')
      await editor.render()
      texts.push(editor.allRawText())
    }
    // 快照还原会重建块表，旧删除闭包仍引用原来的块对象。
    const replayedDeletion = editor.redo()
    await files.persistToDisk(true)
    return [texts, replayedDeletion, saveCalls.at(-1)?.text]
  })
  assert.deepEqual(result, [
    ['乙\n\n丙', '甲字\n\n乙\n\n丙', '甲\n\n乙\n\n丙', '甲字\n\n乙\n\n丙'],
    false, '\uFEFF甲字\r\n\r\n乙\r\n\r\n丙',
  ])
})

await verify('同一帧往返两段只挂一个编辑器，延迟定位不能覆盖最新光标', async page => {
  const result = await page.evaluate(async () => {
    const { editor, files, setMode, contentEl } = window.__it
    files.loadSession('/review/rapid.md', '甲\n\n乙')
    await setMode('edit')
    const [a, , b] = editor.getSession().blocks
    editor.focusBlock(a.id)
    editor.getCmView().dispatch({ changes: { from: 1, insert: '字' }, selection: { anchor: 2 } })
    editor.focusBlock(b.id, { mode: 'end' })
    editor.focusBlock(a.id, { mode: 'start' })
    editor.focusBlock(a.id, { mode: 'pos', pos: 1 })
    await new Promise(resolve => requestAnimationFrame(resolve))
    const view = editor.getCmView()
    return [contentEl.querySelectorAll('.cm-editor').length, view?.hasFocus, view?.state.selection.main.head,
      editor.undo(), editor.allRawText()]
  })
  assert.deepEqual(result, [1, true, 1, true, '甲\n\n乙'])
})

await verify('中文组合输入时保存保留编辑器与候选，确认后仍可继续编辑', async page => {
  await page.evaluate(async () => {
    const { editor, files, setMode } = window.__it
    // 夹具默认在应用下方。Chrome 需要可见的输入区域才能接续同一轮组合输入。
    Object.assign(window.__it.contentEl.style, { position: 'fixed', inset: '0', zIndex: '99' })
    files.loadSession('/review/ime.md', '甲\n\n乙')
    await setMode('edit')
    editor.focusBlock(editor.getSession().blocks[0].id, { mode: 'pos', pos: 1 })
  })
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Input.imeSetComposition', { text: '拼', selectionStart: 1, selectionEnd: 1 })
  await page.waitForFunction(() => window.__it.editor.getCmView().composing, null, { timeout: 3000 })
  const saved = await page.evaluate(async () => {
    const { editor, files, saveCalls } = window.__it
    const view = editor.getCmView()
    const split = editor.operations.splitBlock(editor.getSession().blocks[0], view)
    await files.persistToDisk(true)
    await editor.render()
    return [split, editor.getCmView() === view, view.composing, saveCalls.at(-1)?.text]
  })
  assert.deepEqual(saved, [false, true, true, '甲拼\n\n乙'])
  await cdp.send('Input.insertText', { text: '拼音' })
  await page.waitForFunction(() => !window.__it.editor.getCmView().composing, null, { timeout: 3000 })
  assert.deepEqual(await page.evaluate(() => {
    const { editor } = window.__it
    return [editor.allRawText(), editor.getSession().dirty, editor.getCmView().state.selection.main.head]
  }), ['甲拼音\n\n乙', true, 3])
})

for (const [mode, redo] of [['edit', false], ['source', false], ['edit', true], ['source', true]]) {
  const action = redo ? '重做' : '撤销'
  await verify(mode + ' 已卸载编辑器的延迟' + action + '不能修改下一份文档', async page => {
    const result = await page.evaluate(async ({ mode, redo }) => {
      const { editor, files, setMode } = window.__it
      files.loadSession('/review/old.md', '旧文档')
      await setMode(mode)
      if (mode === 'edit') editor.focusBlock(editor.getSession().blocks[0].id)
      const mac = /Mac/.test(navigator.platform)
      const key = new KeyboardEvent('keydown', {
        key: 'z', code: 'KeyZ', metaKey: mac, ctrlKey: !mac, shiftKey: redo, bubbles: true, cancelable: true,
      })
      editor.getCmView().contentDOM.dispatchEvent(key)
      files.loadSession('/review/new.md', '新文档\n\n第二段')
      await setMode('edit')
      editor.operations.deleteBlock(editor.getSession().blocks[0].id)
      if (redo) editor.undo()
      const before = editor.allRawText()
      await new Promise(resolve => setTimeout(resolve, 0))
      const after = editor.allRawText()
      return [key.defaultPrevented, before, after, redo ? editor.redo() : editor.undo(), editor.allRawText()]
    }, { mode, redo })
    const original = '新文档\n\n第二段'
    const expected = redo ? original : '第二段'
    assert.deepEqual(result, [true, expected, expected, true, redo ? '第二段' : original])
  })
}

await verify('图片占位跨块写回按字面量替换，路径中的美元符号原样存盘', async page => {
  const result = await page.evaluate(async () => {
    const { editor, files, setMode } = window.__it
    files.loadSession('/review/image.md', '\uFEFF甲\r\n\r\n乙')
    await setMode('edit')
    const [first, , last] = editor.getSession().blocks
    editor.focusBlock(first.id, { mode: 'pos', pos: 1 })
    editor.insertImageMarkdownAtCaret('![](TOKEN)')
    editor.focusBlock(last.id)
    const view = editor.getCmView()
    const replaced = editor.replaceInDocument('TOKEN', './images/$&-$$.png')
    await editor.render()
    const again = editor.replaceInDocument('TOKEN', 'wrong')
    return [replaced, again, editor.getCmView() === view, editor.file.captureSave().content]
  })
  assert.deepEqual(result, [true, false, true, '\uFEFF甲![](./images/$&-$$.png)\r\n\r\n乙'])
})

await verify('切换正文承载时释放旧查找栏，旧替换操作不能再写入隐藏块表', async page => {
  const result = await page.evaluate(async () => {
    const { editor, files, setMode } = window.__it
    files.loadSession('/review/search.md', '甲\n\n乙')
    await setMode('edit')
    editor.openFind()
    const q = document.querySelector('.find-input')
    q.value = '甲'
    q.dispatchEvent(new Event('input'))
    document.querySelector('.find-replace').value = '错误'
    const button = document.querySelector('.find-replaceall')
    await setMode('source')
    const closed = !button.isConnected
    button.click()
    editor.openFind()
    const readonly = document.querySelector('.find-expand').hidden
    await setMode('edit')
    return [closed, readonly, !!document.querySelector('.find-bar'), editor.allRawText(), editor.file.state().dirty]
  })
  assert.deepEqual(result, [true, true, false, '甲\n\n乙', false])
})

await verify('全部替换一次发布完整正文，等值替换保留当前编辑器和撤销历史', async page => {
  const result = await page.evaluate(async () => {
    const { editor, files, setMode } = window.__it
    files.loadSession('/review/batch.md', '甲\n\n甲')
    await setMode('edit')
    editor.focusBlock(editor.getSession().blocks[0].id)
    const view = editor.getCmView()
    view.dispatch({ changes: { from: 1, insert: '字' } })
    const seen = []
    editor.file.onContentChange(() => seen.push(editor.allRawText()))
    editor.openFind()
    const q = document.querySelector('.find-input')
    q.value = '甲'
    q.dispatchEvent(new Event('input'))
    const replace = value => {
      document.querySelector('.find-replace').value = value
      document.querySelector('.find-replaceall').click()
    }
    replace('甲')
    await editor.render()
    const same = editor.getCmView() === view
    const undo = editor.undo()
    const before = editor.allRawText()
    const events = seen.splice(0)
    replace('乙')
    await editor.render()
    return [same, undo, before, events, seen, editor.file.captureSave().content]
  })
  assert.deepEqual(result, [true, true, '甲\n\n甲', ['甲\n\n甲'], ['乙\n\n乙'], '乙\n\n乙'])
})

await verify('全部替换同时改名引用和定义后，预览仍指向原链接且没有额外脚注', async page => {
  const result = await page.evaluate(async () => {
    const { editor, files, contentEl } = window.__it
    files.loadSession('/review/refs.md', '[文档][old] 见[^old]\n\n[old]: https://example.com/doc\n\n[^old]: 说明')
    await editor.render()
    editor.openFind()
    const q = document.querySelector('.find-input')
    q.value = 'old'
    q.dispatchEvent(new Event('input'))
    document.querySelector('.find-replace').value = 'new'
    document.querySelector('.find-replaceall').click()
    await editor.render()
    return [contentEl.querySelector('a')?.getAttribute('href'),
      contentEl.querySelectorAll('.footnote-definition').length, editor.file.captureSave().content]
  })
  assert.deepEqual(result, ['https://example.com/doc', 1,
    '[文档][new] 见[^new]\n\n[new]: https://example.com/doc\n\n[^new]: 说明'])
})

await verify('图片占位在未解析尾部时先完成解析再写回，重画和保存不丢失结果', async page => {
  const result = await page.evaluate(async () => {
    const { editor, files, saveCalls } = window.__it
    const head = '\uFEFF' + ('段落'.repeat(150) + '\r\n\r\n').repeat(400)
    files.loadSession('/review/tail-token.md', head + '![](TOKEN)')
    const pending = editor.getSession().blocks.at(-1)?.kind
    const replaced = editor.replaceInDocument('TOKEN', 'images/a.png')
    await editor.render()
    await files.persistToDisk()
    return [pending, replaced, editor.getSession().blocks.some(b => b.kind === 'pending'),
      saveCalls[0]?.text === head + '![](images/a.png)', editor.file.state().dirty]
  })
  assert.deepEqual(result, ['pending', true, false, true, false])
})

await verify('统一 CRLF 的文件恢复混合行尾草稿，两档保存都只还原一次换行', async page => {
  const result = await page.evaluate(async () => {
    const { editor, files, setMode, saveCalls } = window.__it
    const checks = []
    for (const mode of ['edit', 'source']) {
      files.loadSession('/review/draft.md', '\uFEFFdisk\r\n', 1)
      await setMode(mode)
      const restored = editor.file.restoreDraft('甲\r\n乙\n丙\r丁')
      const draft = editor.file.captureDraft()
      const saved = await files.persistToDisk()
      checks.push([restored, draft, saveCalls.at(-1).text, saved, editor.file.state().dirty])
    }
    return checks
  })
  const expected = '\uFEFF甲\r\n乙\r\n丙\r\n丁'
  assert.deepEqual(result, Array(2).fill([true, expected, expected, true, false]))
})

await verify('保存中通知重开同路径，旧快照不能发起写盘', async page => {
  const result = await page.evaluate(async () => {
    const { editor, files, saveCalls } = window.__it
    const path = '/review/reentrant.md'
    files.loadSession(path, '旧正文', 1)
    editor.replaceInDocument('旧正文', '旧修改')
    const stop = editor.subscribeView({
      onModeChange() {}, refreshOutline() {}, onDirty() {}, resetOutline() {}, renderOutline() {},
      restoreReadingPosition() {}, scheduleRecordPosition() {},
      onStatus() {
        if (editor.file.state().saving) files.loadSession(path, '新正文', 1)
      },
    })
    const saved = await files.persistToDisk()
    stop()
    return [saved, saveCalls.length, editor.file.captureDraft(), editor.file.state().saving]
  })
  assert.deepEqual(result, [false, 0, '新正文', false])
})

await verify('恢复草稿保留磁盘基线，切档再存盘', async page => {
  await page.evaluate(async () => {
    const { rememberRecovery } = await import('/src/recovery.ts')
    const path = '/review/draft.md'
    if (!await rememberRecovery(path, '\uFEFFdraft\r\n')) throw Error('写入失败')
    window.__it.files.loadSession(path, '\uFEFFdisk\r\n', 10)
  })
  const button = page.locator('.recover-bar .btn-primary')
  await button.click({ timeout: 3000 })
  const result = await page.evaluate(async () => {
    const { readRecovery } = await import('/src/recovery.ts')
    const { editor, files, setMode, saveCalls } = window.__it
    await setMode('source')
    const session = editor.getSession()
    const before = [session.source.text, editor.allRawText(), session.dirty]
    await files.persistToDisk()
    return [before, saveCalls[0]?.text, session.dirty, await readRecovery(session.source.path)]
  })
  assert.deepEqual(result, [['disk\n', 'draft\n', true], '\uFEFFdraft\r\n', false, null])
})

for (const mode of ['blocks', 'source', 'large']) {
  await verify(mode + ' 保存中继续输入，第二次保存使用第一次返回的时间戳', async page => {
    const result = await page.evaluate(async mode => {
      const { editor, files, setMode, saveQueue, saveCalls } = window.__it
      files.loadSession('/review/save.md', 'old', 1, mode === 'large' ? 22_000_000 : 3)
      if (mode === 'source') await setMode('source')
      const gate = Promise.withResolvers()
      saveQueue.push(gate.promise)
      editor.replaceInDocument('old', 'v1')
      const pending = files.persistToDisk()
      if (saveCalls[0]?.text !== 'v1') throw Error('第一次写入未开始')
      editor.replaceInDocument('v1', 'v2')
      gate.resolve({ ok: true, current_mtime_ms: 2 })
      const safeToClose = await pending
      const s = editor.getSession()
      const before = [s.source.text, editor.allRawText(), s.dirty, safeToClose]
      await files.persistToDisk()
      return [before, saveCalls.map(c => [c.text, c.mtimeMs]), s.dirty]
    }, mode)
    assert.deepEqual(result, [['v1', 'v2', true, false], [['v1', 1], ['v2', 2]], false])
  })
}

await verify('重载等待期间的输入不能被覆盖', async page => {
  const result = await page.evaluate(async () => {
    const { files, editor, io } = window.__it
    const path = '/review/reload.md'
    files.loadSession(path, 'disk', 1)
    const gate = Promise.withResolvers()
    io.read = () => gate.promise
    const pending = files.reloadFromDisk()
    editor.replaceInDocument('disk', 'typed')
    gate.resolve({ path, content: 'external', mtime_ms: 2 })
    await pending
    return [editor.allRawText(), editor.getSession().dirty, editor.getSession().source.mtimeMs]
  })
  assert.deepEqual(result, ['typed', true, 1])
})

await verify('大文件混合行尾和 BOM，保存两次', async page => {
  const result = await page.evaluate(async () => {
    const { files, editor, saveCalls } = window.__it
    const raw = '\uFEFFa\r\n\r\nb\nc\r\n' + 'd\n'.repeat(5100)
    files.loadSession('/review/mixed.md', raw, 1)
    editor.replaceInDocument('c', 'C')
    await files.persistToDisk()
    editor.replaceInDocument('C', 'X\nC')
    await files.persistToDisk()
    return [editor.isLarge(), saveCalls[0]?.text === raw.replace('c', 'C'),
      saveCalls[1]?.text === raw.replace('c', 'X\nC')]
  })
  assert.deepEqual(result, [true, true, true])
})

await verify('连续保存串行取最新正文，等待时允许切档', async page => {
  const result = await page.evaluate(async () => {
    const { files, editor, setMode, saveQueue, saveCalls } = window.__it
    files.loadSession('/review/queue.md', 'a', 1)
    const gate = Promise.withResolvers()
    saveQueue.push(gate.promise)
    editor.replaceInDocument('a', 'b')
    const first = files.persistToDisk()
    await setMode('source')
    editor.replaceInDocument('b', 'c')
    const second = files.persistToDisk()
    const count = saveCalls.length
    gate.resolve({ ok: true, current_mtime_ms: 5 })
    const results = await Promise.all([first, second])
    await setMode('read')
    const s = editor.getSession()
    return [count, results, saveCalls.map(c => [c.text, c.mtimeMs]), editor.allRawText(), s.dirty, s.saving]
  })
  assert.deepEqual(result, [1, [false, true], [['b', 1], ['c', 5]], 'c', false, false])
})

await verify('同一路径重开，旧的读写回执和排队任务均失效', async page => {
  const result = await page.evaluate(async () => {
    const { files, editor, io, saveQueue, saveCalls } = window.__it
    const path = '/review/same.md'
    files.loadSession(path, 'a', 1)
    const read = Promise.withResolvers()
    const write = Promise.withResolvers()
    io.read = () => read.promise
    const reload = files.reloadFromDisk()
    editor.replaceInDocument('a', 'b')
    saveQueue.push(write.promise)
    const old = files.persistToDisk()
    const queued = files.persistToDisk()
    files.loadSession(path, 'new', 3)
    editor.replaceInDocument('new', 'current')
    read.resolve({ path, content: 'late', mtime_ms: 2 })
    write.resolve({ ok: true, current_mtime_ms: 2 })
    await reload
    const s = editor.getSession()
    return [await old, await queued, saveCalls.length, s.source.text, s.source.mtimeMs,
      editor.allRawText(), s.dirty, s.savedAt]
  })
  assert.deepEqual(result, [false, false, 1, 'new', 3, 'current', true, null])
})

await verify('另存为成功后才换路径，保留新编辑和原始编码', async page => {
  const result = await page.evaluate(async () => {
    const { files, editor, io, saveQueue, saveCalls } = window.__it
    const path = '/review/old.md'
    io.detectEnv = () => 'shell'
    io.pickSavePath = async () => '/review/new.md'
    files.loadSession(path, '\uFEFFold\r\n', 1)
    editor.replaceInDocument('old', 'one')
    const gate = Promise.withResolvers()
    saveQueue.push({ ok: false }, gate.promise)
    await files.saveAsFlow()
    const s = editor.getSession()
    const failed = [s.source.path, s.source.mtimeMs, s.dirty]
    const pending = files.saveAsFlow()
    await new Promise(resolve => requestAnimationFrame(resolve))
    if (!s.saving) throw Error('未开始写盘')
    editor.replaceInDocument('one', 'two')
    gate.resolve({ ok: true, current_mtime_ms: 8 })
    await pending
    const saved = [s.source.path, editor.allRawText(), s.dirty]
    await files.persistToDisk()
    return [failed, saved, saveCalls.at(-1).text, saveCalls.at(-1).mtimeMs]
  })
  assert.deepEqual(result, [['/review/old.md', 1, true], ['/review/new.md', 'two\n', true], '\uFEFFtwo\r\n', 8])
})

await verify('打开过程中重入加载，标题、正文和文档变更通知只对应最终会话', async page => {
  const result = await page.evaluate(() => {
    const { files, editor, fileNameEl } = window.__it
    const seen = []
    window.addEventListener('lector:doc-changed', () => seen.push(fileNameEl.textContent))
    const detach = editor.subscribeView({
      onModeChange() {}, onDirty() {}, refreshOutline() {}, resetOutline() {}, renderOutline() {},
      scheduleRecordPosition() {}, onStatus() {},
      restoreReadingPosition() {
        detach()
        files.loadSession('/review/final.md', 'final')
      },
    })
    files.loadSession('/review/first.md', 'first')
    return [seen, fileNameEl.textContent, files.currentDiskPath(), editor.allRawText()]
  })
  assert.deepEqual(result, [['/review/final.md'], '/review/final.md', '/review/final.md', 'final'])
})

await verify('同一外部版本的并发通知只读取一次，取消打开后仍会刷新原文件', async page => {
  const result = await page.evaluate(async () => {
    const { io, files, editor } = window.__it
    const path = '/review/original.md'
    files.loadSession(path, 'before', 1)
    io.detectEnv = () => 'shell'
    let changed
    io.onFileChanged = async handler => { changed = handler; return () => {} }
    files.bindShellEvents()
    const gate = Promise.withResolvers()
    let reads = 0
    io.pickAndRead = () => gate.promise
    io.read = async path => { reads++; return { path, content: 'new', mtime_ms: 5 } }
    const opening = files.openFromShellOrDialog()
    const first = changed({ path, mtime_ms: 5 })
    const second = changed({ path, mtime_ms: 5 })
    const before = reads
    gate.resolve(null)
    await Promise.all([opening, first, second])
    return [before, reads, editor.allRawText(), editor.file.state().mtimeMs]
  })
  assert.deepEqual(result, [0, 1, 'new', 5])
})

await verify('连续请求关闭窗口只弹一次确认，取消后允许重新发起', async page => {
  const result = await page.evaluate(async () => {
    const { io, files, editor } = window.__it
    io.detectEnv = () => 'shell'
    let close
    io.onCloseRequest = async handler => { close = handler; return () => {} }
    files.bindCloseGuard()
    files.loadSession('/review/close.md', 'disk', 1)
    editor.replaceInDocument('disk', 'local')
    const first = close()
    const second = close()
    const buttons = document.querySelectorAll('.modal-footer .btn:not(.btn-danger):not(.btn-primary)')
    for (const button of buttons) button.click()
    const choices = await Promise.all([first, second])
    const retry = close()
    document.querySelector('.modal-footer .btn-danger').click()
    return [buttons.length, choices, await retry]
  })
  assert.deepEqual(result, [1, ['stay', 'stay'], 'close'])
})

for (const action of ['closeFile', 'newDocument', 'onCloseRequest']) {
  await verify(action + ' 离开检查后立即输入，不能丢弃未确认的新版本', async page => {
    const result = await page.evaluate(async action => {
      const { io, files, editor } = window.__it
      files.loadSession('/review/typing.md', 'before', 1)
      io.detectEnv = () => 'shell'
      let request
      io.onCloseRequest = async handler => { request = handler }
      files.bindCloseGuard()
      const pending = action === 'onCloseRequest' ? request() : files[action]()
      editor.replaceInDocument('before', 'typed')
      const answer = await pending
      return [files.currentDiskPath(), editor.allRawText(), editor.file.state().dirty, answer]
    }, action)
    assert.deepEqual(result, ['/review/typing.md', 'typed', true, action === 'onCloseRequest' ? 'stay' : undefined])
  })
}

await verify('换绑时旧路径收到磁盘通知，不能中断正在打开的新文档', async page => {
  const result = await page.evaluate(async () => {
    const { io, files, editor } = window.__it
    const old = '/review/old.md'
    files.loadSession(old, 'old', 1)
    io.detectEnv = () => 'shell'
    let changed
    io.onFileChanged = async handler => { changed = handler }
    files.bindShellEvents()
    const calls = []
    const started = Promise.withResolvers()
    const gate = Promise.withResolvers()
    io.bindDocument = async path => { calls.push(path); started.resolve(); return gate.promise }
    io.pickAndRead = async () => ({ path: '/review/next.md', content: 'next', mtime_ms: 2 })
    io.read = async path => ({ path, content: 'external', mtime_ms: 3 })
    const opening = files.openFromShellOrDialog()
    await started.promise
    const watch = changed({ path: old, mtime_ms: 3 })
    gate.resolve(true)
    await Promise.all([opening, watch])
    return [files.currentDiskPath(), editor.allRawText(), calls]
  })
  assert.deepEqual(result, ['/review/next.md', 'next', ['/review/next.md']])
})

await verify('取消外部重载后仍可选择保留本地内容，采用最新磁盘时间戳', async page => {
  const result = await page.evaluate(async () => {
    const { io, files, editor, saveCalls } = window.__it
    const path = '/review/choice.md'
    io.detectEnv = () => 'shell'
    let changed
    io.onFileChanged = async handler => { changed = handler }
    files.bindShellEvents()
    files.loadSession(path, 'old', 1)
    editor.replaceInDocument('old', 'local')
    await changed({ path, mtime_ms: 3 })
    const bar = document.querySelector('.recover-bar[role="alert"]')
    bar.querySelector('.btn-primary').click()
    document.querySelector('.modal-footer .btn:not(.btn-danger)').click()
    await Promise.resolve()
    await changed({ path, mtime_ms: 7 })
    bar.querySelector('.btn:not(.btn-primary)').click()
    await files.persistToDisk()
    return [saveCalls[0]?.mtimeMs, saveCalls[0]?.text]
  })
  assert.deepEqual(result, [7, 'local'])
})

await verify('预览环境取消选择后可以再次打开文件对话框', async page => {
  await page.waitForSelector('#content .empty-open', { timeout: 3000 })
  const calls = await page.evaluate(async () => {
    let picks = 0
    const click = HTMLInputElement.prototype.click
    HTMLInputElement.prototype.click = function () {
      if (this.type !== 'file') return click.call(this)
      picks++
      this.dispatchEvent(new Event('cancel'))
    }
    try {
      const button = document.querySelector('#content .empty-open')
      button.click()
      await new Promise(resolve => setTimeout(resolve, 0))
      button.click()
      return picks
    } finally {
      HTMLInputElement.prototype.click = click
    }
  })
  assert.equal(calls, 2)
})

await verify('重复绑定壳事件只订阅一次，控制器释放后迟到的注册会被取消', async page => {
  const result = await page.evaluate(async () => {
    const { io, files, editor } = window.__it
    io.detectEnv = () => 'shell'
    const gate = Promise.withResolvers()
    const bound = []
    const released = []
    const handlers = {}
    for (const key of ['onOpen', 'onCloseRequest', 'onFileChanged']) {
      io[key] = async handler => {
        handlers[key] = handler
        bound.push(key)
        await gate.promise
        return () => released.push(key)
      }
    }
    files.loadSession('/review/a.md', 'current', 1)
    io.read = async path => ({ path, content: 'new', mtime_ms: 2 })
    files.bindShellEvents()
    files.bindCloseGuard()
    files.bindShellEvents()
    files.bindCloseGuard()
    files.dispose()
    files.dispose()
    gate.resolve()
    await handlers.onOpen({ path: '/review/b.md' })
    await handlers.onFileChanged({ path: '/review/a.md', mtime_ms: 2 })
    return [bound.sort(), released.sort(), editor.allRawText()]
  })
  const events = ['onCloseRequest', 'onFileChanged', 'onOpen']
  assert.deepEqual(result, [events, events, 'current'])
})

for (const action of ['closeFile', 'newDocument', 'onCloseRequest']) {
  await verify(action + ' 选择保存后继续输入，必须留在原文档', async page => {
    await page.evaluate(action => {
      const it = window.__it
      it.files.loadSession('/review/keep.md', 'a', 1)
      it.editor.replaceInDocument('a', 'v1')
      it.gate = Promise.withResolvers()
      it.saveQueue.push(it.gate.promise)
      if (action === 'onCloseRequest') {
        it.io.detectEnv = () => 'shell'
        it.io.onCloseRequest = async handler => { it.requestClose = handler }
        it.files.bindCloseGuard()
        it.leaving = it.requestClose()
      } else {
        it.leaving = it.files[action]()
      }
    }, action)
    await page.locator('.modal-footer .btn-primary').click({ timeout: 3000 })
    const result = await page.evaluate(async () => {
      const { editor, gate, leaving } = window.__it
      editor.replaceInDocument('v1', 'v2')
      gate.resolve({ ok: true, current_mtime_ms: 2 })
      const decision = await leaving
      return [editor.getSession().source?.path, editor.allRawText(), editor.getSession().dirty, decision]
    })
    assert.deepEqual(result, ['/review/keep.md', 'v2', true, action === 'onCloseRequest' ? 'stay' : undefined])
  })
}

await verify('清空最近文件时重绘空态和重复点击不会恢复旧列表', async page => {
  const result = await page.evaluate(async () => {
    const { io, files, contentEl } = window.__it
    const { t } = await import('/src/i18n.ts')
    const gate = Promise.withResolvers()
    let clears = 0
    io.recentList = async () => ['/review/a.md']
    io.recentClear = () => { clears++; return gate.promise }
    files.renderEmptyState()
    await Promise.resolve()
    contentEl.querySelector('.recent-clear').click()
    files.renderEmptyState()
    contentEl.querySelector('.recent-clear')?.click()
    files.renderEmptyState()
    gate.resolve()
    await gate.promise
    return [clears, !!contentEl.querySelector('.recent-empty'),
      document.querySelector('#lector-toast')?.textContent === t('recentCleared')]
  })
  assert.deepEqual(result, [1, true, true])
})

await verify('最近文件保留前三个完整路径，点击后交给打开流程', async page => {
  const paths = await page.evaluate(async () => {
    const { io, files, contentEl } = window.__it
    io.recentList = async () => ['/one/a.md', '/two/a.md', '/three/b.md', '/four/c.md']
    io.read = async path => ({ path, content: 'picked', mtime_ms: 7, byte_len: 6 })
    files.renderEmptyState()
    await Promise.resolve()
    const items = [...contentEl.querySelectorAll('.recent-item')]
    items[1].click()
    return items.map(item => item.dataset.path)
  })
  assert.deepEqual(paths, ['/one/a.md', '/two/a.md', '/three/b.md'])
  await page.waitForFunction(() => window.__it.files.currentDiskPath() === '/two/a.md', null, { timeout: 3000 })
  assert.equal(await page.evaluate(() => window.__it.editor.allRawText()), 'picked')
})

await verify('外部应用启动完成只更新使用记录，保留等待期间的新设置', async page => {
  const result = await page.evaluate(async () => {
    const { io, files } = window.__it
    const { getSettings, setSettings } = await import('/src/settings.ts')
    const { t } = await import('/src/i18n.ts')
    const gate = Promise.withResolvers()
    const calls = []
    io.openWithApp = (...args) => { calls.push(args); return gate.promise }
    files.loadSession('/review/a.md', 'a', 1)
    setSettings({ ...getSettings(), externalApp: '/Apps/A.app', externalAppArgs: ['--read'] }, false)
    const opened = files.openDefaultApp()
    setSettings({ ...getSettings(), externalApp: '/Apps/B.app', externalAppArgs: ['--edit'],
      externalAppRecent: ['/Apps/B.app'], fontSize: 23 }, false)
    gate.resolve()
    await opened
    const settings = getSettings()
    return [calls, settings.externalApp, settings.externalAppArgs, settings.externalAppRecent, settings.fontSize,
      files.openWithLabel() === t('menuOpenWith', { app: 'B' })]
  })
  assert.deepEqual(result, [[['/review/a.md', '/Apps/A.app', ['--read']]], '/Apps/B.app', ['--edit'],
    ['/Apps/A.app', '/Apps/B.app'], 23, true])
})

await verify('未命名文档首次保存后，系统打开和定位使用新路径', async page => {
  const result = await page.evaluate(async () => {
    const { io, files } = window.__it
    const { t } = await import('/src/i18n.ts')
    const calls = []
    io.openWithDefault = async path => calls.push(['open', path])
    io.revealInFolder = async path => calls.push(['reveal', path])
    io.detectEnv = () => 'shell'
    io.pickSavePath = async () => '/review/saved.md'
    await files.newDocument()
    await files.openDefaultApp()
    await files.revealCurrent()
    const warned = document.querySelector('#lector-toast')?.textContent === t('menuNeedDiskFile')
    await files.persistToDisk()
    await files.openDefaultApp()
    await files.revealCurrent()
    return [warned, calls]
  })
  assert.deepEqual(result, [true, [['open', '/review/saved.md'], ['reveal', '/review/saved.md']]])
})

await verify('最近列表迟到不能卸载已打开的大文件', async page => {
  const result = await page.evaluate(async () => {
    const { io, files, contentEl } = window.__it
    const gate = Promise.withResolvers()
    io.recentList = () => gate.promise
    files.renderEmptyState()
    files.loadSession('/review/big.md', 'body', 1, 22_000_000)
    gate.resolve([])
    await gate.promise
    return !!contentEl.querySelector('.large-doc-host .cm-content')
  })
  assert.equal(result, true)
})

await verify('长文档保存后继续分片，尾部始终与首次读取的偏移对齐', async page => {
  const result = await page.evaluate(async () => {
    const { files, editor, saveCalls } = window.__it
    const raw = 'first\n\n' + '正文'.repeat(256).concat('\n\n').repeat(3000)
    const expected = raw.replace('first', 'longer-heading')
    files.loadSession('/review/tail.md', raw, 1)
    const pending = () => editor.getSession().blocks.at(-1)
    if (pending()?.kind !== 'pending') throw Error('未触发分片')
    const start = pending().start
    editor.replaceInDocument('first', 'longer-heading')
    await files.persistToDisk()
    const revision = editor.getSession().revision
    const end = performance.now() + 5000
    while (pending()?.kind === 'pending' && pending().start === start && performance.now() < end) {
      await new Promise(resolve => setTimeout(resolve, 10))
    }
    return [pending()?.start !== start, saveCalls[0]?.text === expected, editor.allRawText() === expected,
      revision === editor.getSession().revision, editor.getSession().dirty]
  })
  assert.deepEqual(result, [true, true, true, true, false])
})

await verify('过期的草稿恢复按钮不能覆盖新输入，主动放弃会删除记录', async page => {
  await page.evaluate(async () => {
    const { rememberRecovery } = await import('/src/recovery.ts')
    const path = '/review/abandon.md'
    await rememberRecovery(path, 'draft')
    window.__it.files.loadSession(path, 'disk', 1)
  })
  await page.waitForSelector('.recover-bar .btn-primary', { timeout: 3000 })
  const result = await page.evaluate(async () => {
    const { editor, files } = window.__it
    const restore = document.querySelector('.recover-bar .btn-primary')
    editor.replaceInDocument('disk', 'edited')
    restore.click()
    const text = editor.allRawText()
    files.loadSession('/review/abandon.md', 'disk', 2)
    return text
  })
  assert.equal(result, 'edited')
  await page.locator('.recover-bar .btn:not(.btn-primary)').click({ timeout: 3000 })
  assert.equal(await page.evaluate(async () => {
    const { readRecovery } = await import('/src/recovery.ts')
    return await readRecovery('/review/abandon.md')
  }), null)
})

await verify('冷启动读盘晚于新建，不能替换已经输入的正文', async page => {
  const result = await page.evaluate(async () => {
    const { editor, files, io } = window.__it
    const gate = Promise.withResolvers()
    const started = Promise.withResolvers()
    io.takePendingOpen = async () => '/review/launch.md'
    io.read = () => {
      started.resolve()
      return gate.promise
    }
    const pending = files.openPending()
    await started.promise
    await files.newDocument()
    editor.insertImageMarkdownAtCaret('typed')
    gate.resolve({ path: '/review/launch.md', content: 'late', mtime_ms: 2 })
    await pending
    return [editor.allRawText().trim(), editor.getSession().dirty]
  })
  assert.deepEqual(result, ['typed', true])
})

await verify('聚焦多行块再离开，未输入的混合行尾不能被改写', async page => {
  const result = await page.evaluate(async () => {
    const { editor, files, setMode, saveCalls } = window.__it
    files.loadSession('/review/focus.md', 'a\r\nb\n\nend', 1)
    await setMode('edit')
    const session = editor.getSession()
    editor.focusBlock(session.blocks[0].id)
    if (!editor.getCmView()) throw Error('没有聚焦块')
    editor.defocus()
    const before = [session.dirty, session.revision]
    editor.replaceInDocument('end', 'END')
    await files.persistToDisk()
    return [before, saveCalls[0].text]
  })
  assert.deepEqual(result, [[false, 0], 'a\r\nb\n\nEND'])
})

await verify('旧版保存成功后仍为新输入记草稿', async page => {
  await page.evaluate(async () => {
    const { editor, files, saveQueue } = window.__it
    files.loadSession('/review/recent-edit.md', '\uFEFFold\r\n', 1)
    const gate = Promise.withResolvers()
    saveQueue.push(gate.promise)
    editor.replaceInDocument('old', 'saved')
    const pending = files.persistToDisk()
    editor.replaceInDocument('saved', 'draft')
    gate.resolve({ ok: true, current_mtime_ms: 2 })
    await pending
  })
  await page.waitForFunction(async () => {
    const { readRecovery } = await import('/src/recovery.ts')
    const draft = await readRecovery('/review/recent-edit.md')
    return draft?.content === '\uFEFFdraft\r\n'
  }, undefined, { timeout: 5000, polling: 100 })
})

await verify('切换文件、新建与关闭共用壳绑定，取消打开保留当前路径', async page => {
  const result = await page.evaluate(async () => {
    const { io, files, editor } = window.__it
    io.detectEnv = () => 'shell'
    const calls = []
    io.bindDocument = async (path, untitled) => {
      calls.push([path, untitled, editor.getSession().source?.path ?? null])
      return true
    }
    io.watch = () => { throw Error('监听必须跟随绑定，不能独立发起') }
    for (const path of ['/review/a.md', null, '/review/b.md']) {
      io.pickAndRead = async () => path ? { path, content: path, mtime_ms: 1 } : null
      await files.openFromShellOrDialog()
    }
    await files.newDocument()
    const untitled = editor.getSession().source.path
    await files.closeFile()
    return { calls, untitled, closed: !editor.getSession().source }
  })
  assert.deepEqual(result.calls, [
    ['/review/a.md', false, null], ['/review/b.md', false, '/review/a.md'],
    [null, true, '/review/b.md'], [null, false, result.untitled],
  ])
  assert.ok(result.closed)
})

await verify('其他窗口已持有目标文件时保留当前会话', async page => {
  const result = await page.evaluate(async () => {
    const { io, files, editor } = window.__it
    files.loadSession('/review/a.md', 'original', 1)
    io.detectEnv = () => 'shell'
    io.bindDocument = async () => false
    io.pickAndRead = async () => ({ path: '/review/b.md', content: 'other', mtime_ms: 2 })
    await files.openFromShellOrDialog()
    return [files.currentDiskPath(), editor.allRawText()]
  })
  assert.deepEqual(result, ['/review/a.md', 'original'])
})

await verify('冷启动读取失败释放路径占位', async page => {
  const result = await page.evaluate(async () => {
    const { io, files, editor } = window.__it
    const calls = []
    io.detectEnv = () => 'shell'
    io.takePendingOpen = async () => '/review/missing.md'
    io.bindDocument = async (path, untitled) => { calls.push([path, untitled]); return true }
    io.read = async () => { throw Error('missing') }
    await files.openPending()
    return [calls, editor.getSession().source]
  })
  assert.deepEqual(result, [[[null, false]], null])
})

await verify('换绑期间继续输入，恢复原绑定后才允许写盘', async page => {
  const result = await page.evaluate(async () => {
    const { io, files, editor, saveCalls } = window.__it
    files.loadSession('/review/a.md', 'original', 1)
    io.detectEnv = () => 'shell'
    io.pickAndRead = async () => ({ path: '/review/b.md', content: 'other', mtime_ms: 2 })
    const started = Promise.withResolvers()
    const gate = Promise.withResolvers()
    const calls = []
    io.bindDocument = async path => {
      calls.push(path)
      started.resolve()
      return gate.promise
    }
    const opening = files.openFromShellOrDialog()
    await started.promise
    editor.replaceInDocument('original', 'typed')
    const saving = files.persistToDisk()
    const before = saveCalls.length
    gate.resolve(true)
    await Promise.all([opening, saving])
    return [before, calls, files.currentDiskPath(), editor.allRawText(), saveCalls.map(c => c.path)]
  })
  assert.deepEqual(result, [0, ['/review/b.md', '/review/a.md'], '/review/a.md', 'typed', ['/review/a.md']])
})

await verify('切换和关闭后忽略旧文件的监听事件，当前文件只重载一次', async page => {
  const result = await page.evaluate(async () => {
    const { io, files, editor } = window.__it
    io.detectEnv = () => 'shell'
    let changed
    io.onFileChanged = async handler => { changed = handler }
    files.bindShellEvents()
    const reads = []
    io.read = async path => {
      reads.push(path)
      return { path, content: 'updated', mtime_ms: 2 }
    }
    for (const path of ['/review/a.md', '/review/b.md']) {
      io.pickAndRead = async () => ({ path, content: 'disk', mtime_ms: 1 })
      await files.openFromShellOrDialog()
    }
    await changed({ path: '/review/a.md', mtime_ms: 2 })
    await changed({ path: '/review/b.md', mtime_ms: 2 })
    await changed({ path: '/review/b.md', mtime_ms: 2 })
    const text = editor.allRawText()
    await files.closeFile()
    await changed({ path: '/review/b.md', mtime_ms: 3 })
    return [reads, text, editor.getSession().source]
  })
  assert.deepEqual(result, [['/review/b.md'], 'updated', null])
})

await verify('另存为目标已在别窗打开，保留原文档、未保存内容和草稿', async page => {
  const result = await page.evaluate(async () => {
    const { io, files, editor } = window.__it
    const { t } = await import('/src/i18n.ts')
    const { rememberRecovery, readRecovery } = await import('/src/recovery.ts')
    const path = '/review/first.md'
    files.loadSession(path, 'before', 1)
    editor.replaceInDocument('before', 'edited')
    await rememberRecovery(path, 'edited')
    io.detectEnv = () => 'shell'
    io.pickSavePath = async () => '/review/occupied.md'
    io.save = async () => { throw 'document_in_use' }
    const saved = await files.saveAsFlow()
    return [
      saved, files.currentDiskPath(), editor.allRawText(), editor.getSession().dirty,
      (await readRecovery(path))?.content, document.querySelector('#lector-toast')?.textContent === t('saveTargetInUse'),
    ]
  })
  assert.deepEqual(result, [false, '/review/first.md', 'edited', true, 'edited', true])
})

await verify('并发打开按顺序换绑，迟到的旧回执不能覆盖新文件', async page => {
  const result = await page.evaluate(async () => {
    const { io, files, editor } = window.__it
    io.detectEnv = () => 'shell'
    let open
    io.onOpen = async handler => { open = handler }
    files.bindShellEvents()
    io.read = async path => ({ path, content: path, mtime_ms: 1 })
    const started = Promise.withResolvers()
    const gate = Promise.withResolvers()
    const calls = []
    io.bindDocument = async path => {
      calls.push(path)
      started.resolve()
      return gate.promise
    }
    const first = open({ path: '/review/slow.md' })
    await started.promise
    const second = open({ path: '/review/last.md' })
    await Promise.resolve()
    const waiting = calls.length
    gate.resolve(true)
    await Promise.all([first, second])
    return [waiting, calls.at(-1), files.currentDiskPath(), editor.allRawText()]
  })
  assert.deepEqual(result, [1, '/review/last.md', '/review/last.md', '/review/last.md'])
})

await verify('启动标题只用于加载，另存为与关闭同步更新窗口并通知一次', async page => {
  const result = await page.evaluate(async () => {
    const { files, io, fileNameEl } = window.__it
    window.__lectorTitle = 'boot.md'
    const events = []
    window.addEventListener('lector:doc-changed', () => {
      events.push([files.currentDiskPath(), fileNameEl.textContent, fileNameEl.dataset.present])
    })
    io.detectEnv = () => 'shell'
    io.takePendingOpen = async () => '/review/boot.md'
    io.read = async path => ({ path, content: 'body', mtime_ms: 1 })
    await files.openPending()
    io.pickSavePath = async () => '/review/next.md'
    await files.saveAsFlow()
    await files.persistToDisk(true)
    await files.closeFile()
    return [events, document.title, document.documentElement.classList.contains('is-loading')]
  })
  assert.deepEqual(result, [[
    ['/review/boot.md', '/review/boot.md', 'true'],
    ['/review/next.md', '/review/next.md', 'true'],
    [null, 'Lector', 'false'],
  ], 'Lector', false])
})

await verify('旧的外部修改提示不能把时间戳写进下一份文档', async page => {
  const result = await page.evaluate(async () => {
    const { files, editor, io, saveCalls } = window.__it
    io.detectEnv = () => 'shell'
    let changed
    io.onFileChanged = async handler => { changed = handler }
    files.bindShellEvents()
    files.loadSession('/review/first.md', 'disk', 1)
    editor.replaceInDocument('disk', 'edited')
    await changed({ path: '/review/first.md', mtime_ms: 42 })
    const oldKeep = document.querySelector('.recover-bar .btn:not(.btn-primary)')
    files.loadSession('/review/second.md', 'new', 5)
    oldKeep.click()
    editor.replaceInDocument('new', 'changed')
    await files.persistToDisk()
    return [saveCalls[0]?.path, saveCalls[0]?.mtimeMs]
  })
  assert.deepEqual(result, ['/review/second.md', 5])
})

await verify('同路径、同时间戳保存也使等待中的磁盘重载失效', async page => {
  const result = await page.evaluate(async () => {
    const { files, editor, io, saveQueue } = window.__it
    const path = '/review/reload-baseline.md'
    files.loadSession(path, 'current', 1)
    const gate = Promise.withResolvers()
    io.read = () => gate.promise
    const pending = files.reloadFromDisk()
    saveQueue.push({ ok: true, current_mtime_ms: 1 })
    await files.persistToDisk(true)
    gate.resolve({ path, content: 'stale', mtime_ms: 1 })
    await pending
    return [editor.allRawText(), editor.getSession().savedAt !== null]
  })
  assert.deepEqual(result, ['current', true])
})

await verify('保留本地改动使用最新外部时间戳，等待中的草稿仍按磁盘编码落库', async page => {
  const path = '/review/keep-draft.md'
  await page.evaluate(async path => {
    const { files, editor, io } = window.__it
    io.detectEnv = () => 'shell'
    let changed
    io.onFileChanged = async handler => { changed = handler }
    files.bindShellEvents()
    files.loadSession(path, '\uFEFFdisk\r\n', 1)
    editor.replaceInDocument('disk', 'typed')
    for (const mtime_ms of [2, 4, 3]) await changed({ path, mtime_ms })
    document.querySelector('.recover-bar .btn:not(.btn-primary)').click()
  }, path)
  await page.waitForFunction(async path => {
    const { readRecovery } = await import('/src/recovery.ts')
    return (await readRecovery(path))?.content === '\uFEFFtyped\r\n'
  }, path, { timeout: 5000, polling: 100 })
  const result = await page.evaluate(async () => {
    const { files, saveCalls } = window.__it
    await files.persistToDisk()
    return [saveCalls[0].text, saveCalls[0].mtimeMs]
  })
  assert.deepEqual(result, ['\uFEFFtyped\r\n', 4])
})

await verify('块档和源码档读取草稿不打断编辑，大文件跳过草稿但保留保存能力', async page => {
  const result = await page.evaluate(async () => {
    const { files, editor, setMode, saveCalls } = window.__it
    const raw = '\uFEFFone\r\n\r\ntwo\r\n'
    files.loadSession('/review/small.md', raw, 1)
    await setMode('edit')
    editor.focusBlock(editor.getSession().blocks[0].id)
    const view = editor.getCmView()
    view.dispatch({ changes: { from: 3, insert: '!' }, selection: { anchor: 4 } })
    const state = view.state
    const blockDraft = editor.file.captureDraft()
    const unchanged = view === editor.getCmView() && view.state === state
    await setMode('source')
    editor.replaceInDocument('two', 'second')
    const sourceDraft = editor.file.captureDraft()
    await files.persistToDisk()
    files.loadSession('/review/large.md', raw, 1, 22_000_000)
    editor.replaceInDocument('one', 'first')
    const largeDraft = editor.file.captureDraft()
    await files.persistToDisk()
    return [blockDraft, unchanged, sourceDraft, saveCalls[0].text, largeDraft, saveCalls[1].text]
  })
  const block = '\uFEFFone!\r\n\r\ntwo\r\n'
  const source = block.replace('two', 'second')
  assert.deepEqual(result, [block, true, source, source, null, block.replace('one!', 'first')])
})

await browser.close()
