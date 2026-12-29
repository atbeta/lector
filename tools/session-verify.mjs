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
