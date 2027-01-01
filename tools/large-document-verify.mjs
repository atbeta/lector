// 使用真实整篇 CodeMirror 和保存快照。除字节预检外，短夹具可用壳返回的长度触发降级。
import assert from 'node:assert/strict'
import { exitSkipped, launchBrowser } from './browser.mjs'
import { mountControllers } from './controller-fixture.mjs'

const browser = await launchBrowser()
if (!browser) exitSkipped('大文件', process.argv.includes('--strict'))
const url = process.argv[2] ?? 'http://localhost:5199/'

async function verify(name, run, expected) {
  const page = await browser.newPage()
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  try {
    await page.goto(url + '?doc=empty')
    await page.waitForSelector('.empty-new')
    await page.evaluate(mountControllers)
    await page.evaluate(async () => {
      const { createLargeDocument } = await import('/src/largeDocument.ts')
      window.createLarge = (text, callbacks = {}) => createLargeDocument({
        contentEl: window.__it.contentEl, getSourceText: () => text, onDirty() {}, onScroll() {}, ...callbacks,
      })
      window.mounted = () => [
        document.querySelectorAll('.large-doc-host .cm-editor').length,
        document.querySelectorAll('.large-file-bar[role="status"]').length,
        window.__it.contentEl.classList.contains('large-doc'),
        document.documentElement.classList.contains('large-file'),
      ]
    })
    assert.deepEqual(await page.evaluate(run), expected)
    assert.deepEqual(errors, [])
    console.log('PASS', name)
  } catch (error) {
    console.error('FAIL', name, error)
    process.exitCode = 1
  } finally {
    await page.close()
  }
}

const active = [1, 1, true, true]
const empty = [0, 0, false, false]

await verify('超过 20 MiB 的稀疏正文按真实字节数降级，末尾空行、BOM 和 CRLF 完整保留', () => {
  const { editor } = window.__it
  const raw = '\uFEFF' + ('large document check '.repeat(50) + '\r\n\r\n').repeat(21000)
  editor.file.loadSession('/review/crlf.md', raw)
  const { bytes, totalLines } = editor.getLargeInfo()
  const view = editor.getCmView()
  const exact = editor.file.captureSave().content === raw
  view.dispatch({ changes: { from: view.state.doc.length, insert: '末尾' } })
  const write = editor.file.captureSave()
  const state = [editor.isLarge(), bytes, totalLines, view.state.doc.lines, exact,
    write.content === raw + '末尾', write.commit(write.path, 2)]
  editor.file.resetDocument()
  return state
}, [true, 22134003, 42001, 42001, true, true, 'clean'])

await verify('裸 CR 连续列表走预检，锁定源码档，未改保存逐字节保留 BOM 与行尾', async () => {
  const { editor } = window.__it
  const raw = '\uFEFF' + '- a\r'.repeat(5000) + '- b'
  editor.file.loadSession('/review/list.md', raw)
  await editor.setViewMode('edit')
  return [editor.isLarge(), editor.getViewMode(), editor.getLargeInfo().totalLines,
    editor.getSession().blocks.length, editor.file.captureSave().content === raw, mounted()]
}, [true, 'source', 5001, 0, true, active])

await verify('投影超预算后重复挂载保留输入、查找和同一视图，重新配置时释放旧滚动监听', async () => {
  let scrolls = 0
  let edits = 0
  const large = createLarge('abc', { onScroll: () => scrolls++, onDirty: () => edits++ })
  let samples = 0
  const head = large.prepareOpen('abc', 3, () => {
    samples++
    return { headBlocks: 50001, covered: 1 }
  })
  large.mountLargeDocument()
  const view = large.getView()
  view.dispatch({ changes: { from: 3, insert: '!' } })
  large.mountLargeDocument()
  large.revealFind([{ start: 0, end: 3 }], 0)
  const hit = !!view.dom.querySelector('.find-hit--current')
  large.clearFind()
  const before = [samples, head, large.isActive(), mounted(), view === large.getView(), large.saveText(), edits,
    large.isDirty(), hit, !!view.dom.querySelector('.find-hit')]
  view.scrollDOM.dispatchEvent(new Event('scroll'))
  large.prepareOpen('new', 3, value => ({ headBlocks: 1, covered: value.length }))
  view.scrollDOM.dispatchEvent(new Event('scroll'))
  const after = [mounted(), scrolls, large.isDirty(), large.getView(), large.isActive()]
  large.destroy()
  large.destroy()
  return [before, after, mounted()]
}, [[1, null, true, active, true, 'abc!', 1, true, true, false], [empty, 1, false, null, false], empty])

await verify('提示条挂载失败时撤销编辑器和样式，重试只挂一份', () => {
  const large = createLarge('content')
  large.prepareOpen('content', 22000000, () => { throw Error('unexpected parse') })
  const append = document.body.appendChild
  document.body.appendChild = function (node) {
    if (node.classList?.contains('large-file-bar')) throw new Error('notice failure')
    return append.call(this, node)
  }
  let reason
  try {
    large.mountLargeDocument()
  } catch (error) {
    reason = error.message
  } finally {
    delete document.body.appendChild
  }
  const failed = [reason, mounted(), large.getView(), large.getInfo().words]
  large.mountLargeDocument()
  const retried = mounted()
  large.destroy()
  return [failed, retried, mounted()]
}, [['notice failure', empty, null, null], active, empty])

await verify('逐键编辑与同版保存回执均不拼全文，只有获取写盘快照时序列化一次', () => {
  const { editor } = window.__it
  editor.file.loadSession('/review/large.md', 'abc', 1, 22000000)
  const view = editor.getCmView()
  const proto = Object.getPrototypeOf(view.state.doc)
  const own = Object.getOwnPropertyDescriptor(proto, 'toString')
  const original = proto.toString
  let reads = 0
  proto.toString = function () {
    reads++
    return original.call(this)
  }
  try {
    for (const insert of ['A', 'B', 'C']) view.dispatch({ changes: { from: view.state.doc.length, insert } })
    const edited = [reads, editor.file.state().dirty, editor.file.state().revision]
    const write = editor.file.captureSave()
    const captured = [reads, write.content]
    return [edited, captured, write.commit(write.path, 2), reads]
  } finally {
    if (own) Object.defineProperty(proto, 'toString', own)
    else delete proto.toString
  }
}, [[0, true, 3], [1, 'abcABC'], 'clean', 1])

await verify('混合行尾保存期间继续编辑，旧快照不能清脏，同路径重开后旧回执失效', () => {
  const { editor } = window.__it
  const { file } = editor
  const raw = '\uFEFFa\r\nb\nc\rd'
  const path = '/review/mixed.md'
  file.loadSession(path, raw, 1, 22000000)
  editor.replaceInDocument('b', 'B')
  const first = file.captureSave()
  editor.replaceInDocument('c', 'C')
  const result = first.commit(path, 2)
  const second = file.captureSave()
  const saved = second.commit(path, 3)
  const late = file.captureSave()
  file.loadSession(path, 'new', 4, 22000000)
  editor.replaceInDocument('new', 'new!')
  return [first.content, result, second.content, saved, late.commit(path, 5),
    file.state().dirty, file.captureSave().content, file.state().mtimeMs, mounted()]
}, ['\uFEFFa\r\nB\nc\rd', 'dirty', '\uFEFFa\r\nB\nC\rd', 'clean', 'stale', true, 'new!', 4, active])

await verify('后台统计只通知当前文档，完成通知中可直接重开普通长文统计', async () => {
  const results = []
  let text = 'old old old'
  const finished = Promise.withResolvers()
  const large = createLarge(text, {
    getSourceText: () => text,
    onWordsReady() {
      results.push(large.getInfo().words)
      if (results.length === 1) {
        text = 'next'
        large.prepareOpen(text, 4, value => ({ headBlocks: 1, covered: value.length }))
        large.beginWordCount()
      } else finished.resolve()
    },
  })
  large.prepareOpen(text, 22000000, () => { throw Error('unexpected parse') })
  large.mountLargeDocument()
  text = 'new file'
  large.prepareOpen(text, 22000000, () => { throw Error('unexpected parse') })
  large.mountLargeDocument()
  const pending = large.getInfo().words
  await Promise.race([finished.promise, new Promise((_, reject) => setTimeout(() => reject(Error('timeout')), 3000))])
  const current = large.getInfo()
  large.destroy()
  return [pending, results, current, large.getInfo(), mounted()]
}, [null, [2, 1], { bytes: 4, totalLines: 1, words: 1 }, { bytes: 0, totalLines: 0, words: null }, empty])

await browser.close()
