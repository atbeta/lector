// 用可控的 IO 完成顺序验证会话转换，真实 CM、IndexedDB 和恢复条都留在页面内。
import assert from 'node:assert/strict'
import { launchBrowser, exitSkipped } from './browser.mjs'
import { mountControllers } from './controller-fixture.mjs'

const browser = await launchBrowser()
if (!browser) exitSkipped('文档生命周期', process.argv.includes('--strict'))
const url = process.argv[2] ?? 'http://localhost:5199/'

async function verify(name, test) {
  const page = await browser.newPage()
  const errors = []
  page.on('pageerror', e => errors.push(String(e)))
  try {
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
    const before = [session.source.text, editor.draftText(), session.dirty]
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
      const before = [s.source.text, editor.draftText(), s.dirty, safeToClose]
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
    return [editor.draftText(), editor.getSession().dirty, editor.getSession().source.mtimeMs]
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
    return [count, results, saveCalls.map(c => [c.text, c.mtimeMs]), editor.draftText(), s.dirty, s.saving]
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
      editor.draftText(), s.dirty, s.savedAt]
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
    const saved = [s.source.path, editor.draftText(), s.dirty]
    await files.persistToDisk()
    return [failed, saved, saveCalls.at(-1).text, saveCalls.at(-1).mtimeMs]
  })
  assert.deepEqual(result, [['/review/old.md', 1, true], ['/review/new.md', 'two\n', true], '\uFEFFtwo\r\n', 8])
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
      return [editor.getSession().source?.path, editor.draftText(), editor.getSession().dirty, decision]
    })
    assert.deepEqual(result, ['/review/keep.md', 'v2', true, action === 'onCloseRequest' ? 'stay' : undefined])
  })
}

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
    return [pending()?.start !== start, saveCalls[0]?.text === expected, editor.draftText() === expected,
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
    const text = editor.draftText()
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
    return [editor.draftText().trim(), editor.getSession().dirty]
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

await browser.close()
