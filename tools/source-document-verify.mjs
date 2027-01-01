// 使用真实的整篇 CM 检查挂载边界，文件回执与切档通过实际编辑器入口触发。
import assert from 'node:assert/strict'
import { exitSkipped, launchBrowser } from './browser.mjs'
import { mountControllers } from './controller-fixture.mjs'

const browser = await launchBrowser()
if (!browser) exitSkipped('源码编辑器', process.argv.includes('--strict'))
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
      const { createSourceEditor } = await import('/src/sourceDocument.ts')
      const { contentEl } = window.__it
      window.sourceEditor = (options = {}) => createSourceEditor({
        contentEl, onScroll() {}, onDocChanged() {},
        onUndoFallback: () => false, onRedoFallback: () => false, ...options,
      })
      window.mounted = () => [
        contentEl.querySelectorAll('.source-doc-host .cm-editor').length,
        contentEl.classList.contains('source-doc'),
        contentEl.querySelectorAll('.source-doc-host .cm-lineNumbers').length,
        !!document.querySelector('.large-file-bar'),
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

const active = [1, true, 1, false]
const empty = [0, false, 0, false]

await verify('重复挂载保留未保存输入，拆卸只移除自己的宿主和滚动监听', () => {
  const { contentEl } = window.__it
  const other = document.createElement('div')
  other.className = 'source-doc-host'
  contentEl.appendChild(other)
  let scrolls = 0
  const seen = []
  const source = sourceEditor({
    onScroll: () => scrolls++,
    onDocChanged: () => seen.push([source.isDirty(), source.saveText()]),
  })
  source.mount('abc', 'abc')
  const view = source.getView()
  view.dispatch({ changes: { from: 3, insert: '!' } })
  source.mount('abc', 'abc')
  const host = view.dom.parentElement
  const before = [view === source.getView(), source.text(), source.mountedText(), mounted()]
  view.scrollDOM.dispatchEvent(new Event('scroll'))
  source.destroy(true)
  source.destroy(true)
  view.scrollDOM.dispatchEvent(new Event('scroll'))
  source.replaceAll('stale')
  source.markSaved('stale')
  return [before, seen, scrolls, host.isConnected, other.isConnected, mounted(),
    source.getView(), source.text(), source.saveText(), source.isDirty()]
}, [[true, 'abc!', 'abc', active], [[true, 'abc!']], 1, false, true, empty, null, '', '', false])

await verify('挂载失败不残留节点或样式，重试仍能接回选区和历史', () => {
  const { contentEl } = window.__it
  const source = sourceEditor()
  source.mount('ab', 'ab')
  const view = source.getView()
  view.dispatch({ changes: { from: 2, insert: 'c' }, selection: { anchor: 1, head: 3 } })
  const proto = Object.getPrototypeOf(view)
  source.destroy(true)
  const focus = proto.focus
  let reason
  try {
    proto.focus = () => { throw new Error('focus failed') }
    source.mount('abc', 'ab')
  } catch (error) {
    reason = error.message
  } finally {
    proto.focus = focus
  }
  const failed = [reason, source.isActive(), mounted(), !!contentEl.querySelector('.source-doc-host')]
  source.mount('abc', 'ab')
  const next = source.getView()
  const { anchor, head } = next.state.selection.main
  const restored = [anchor, head, mounted(), source.isDirty()]
  const key = new KeyboardEvent('keydown', {
    key: 'z', code: 'KeyZ', keyCode: 90, bubbles: true, cancelable: true,
    metaKey: navigator.platform.includes('Mac'), ctrlKey: !navigator.platform.includes('Mac'),
  })
  next.contentDOM.dispatchEvent(key)
  return [failed, restored, source.text(), source.isDirty()]
}, [['focus failed', false, empty, false], [1, 3, active, true], 'ab', false])

await verify('切档接回双向历史和选区，重新打开同路径同正文时隔离旧历史', async () => {
  const { editor, setMode } = window.__it
  const path = '/review/source.md'
  editor.file.loadSession(path, 'abc')
  await setMode('source')
  const view = editor.getCmView()
  view.dispatch({ changes: { from: 3, insert: '1' }, selection: { anchor: 3, head: 1 } })
  view.dispatch({ changes: { from: 4, insert: '2' }, userEvent: 'input.paste' })
  editor.undo()
  await setMode('read')
  await setMode('source')
  const next = editor.getCmView()
  const { anchor, head } = next.state.selection.main
  const before = [view !== next, anchor, head, editor.allRawText()]
  const redo = [editor.redo(), editor.allRawText()]
  const undo = [editor.undo(), editor.undo(), editor.allRawText(), editor.file.state().dirty]
  editor.file.loadSession(path, 'abc')
  return [before, redo, undo, editor.redo(), editor.allRawText(), editor.file.state().dirty]
}, [[true, 3, 1, 'abc1'], [true, 'abc12'], [true, true, 'abc', false], false, 'abc', false])

await verify('只改变混合行尾的草稿在同步通知、撤销、切档和保存后仍保持原字节', async () => {
  const { editor, setMode } = window.__it
  editor.file.loadSession('/review/mixed.md', '\uFEFF甲\r\n乙\n丙')
  await setMode('source')
  const draft = '\uFEFF甲\n乙\r\n丙'
  const seen = []
  const stop = editor.file.onContentChange(() => seen.push([editor.file.state().dirty, editor.file.captureDraft()]))
  const restored = editor.file.restoreDraft(draft)
  stop()
  const view = editor.getCmView()
  view.dispatch({ changes: { from: 0, insert: '1' } })
  const undo = [editor.undo(), editor.file.state().dirty, editor.file.captureDraft()]
  await setMode('read')
  const blocks = editor.file.captureSave().content
  await setMode('source')
  const write = editor.file.captureSave()
  return [restored, seen, undo, blocks, write.content, write.commit(write.path, 2), editor.file.captureDraft()]
}, [true, [[true, '\uFEFF甲\n乙\r\n丙']], [true, true, '\uFEFF甲\n乙\r\n丙'],
  '\uFEFF甲\n乙\r\n丙', '\uFEFF甲\n乙\r\n丙', 'clean', '\uFEFF甲\n乙\r\n丙'])

await verify('保存期间继续编辑，回执只推进磁盘基线，撤回后切档能重建已保存的块表', async () => {
  const { editor, setMode } = window.__it
  editor.file.loadSession('/review/saved.md', '\uFEFFA\r\nB\nC\rD')
  await setMode('source')
  const view = editor.getCmView()
  view.dispatch({ changes: { from: 0, to: 1, insert: 'first' } })
  const write = editor.file.captureSave()
  view.dispatch({ changes: { from: 6, to: 7, insert: 'next' }, userEvent: 'input.paste' })
  const result = write.commit(write.path, 2)
  const after = editor.file.captureDraft()
  const undo = [editor.undo(), editor.file.state().dirty, editor.file.captureDraft()]
  await setMode('read')
  const blocks = editor.file.captureSave().content
  await setMode('source')
  return [write.content, result, after, undo, blocks, editor.redo(), editor.file.captureDraft()]
}, ['\uFEFFfirst\r\nB\nC\rD', 'dirty', '\uFEFFfirst\r\nnext\nC\rD', [true, false, '\uFEFFfirst\r\nB\nC\rD'],
  '\uFEFFfirst\r\nB\nC\rD', true, '\uFEFFfirst\r\nnext\nC\rD'])

await verify('切档撤销后再次切档，重做仍可恢复混合行尾的正文', async () => {
  const { editor, setMode } = window.__it
  const raw = '\uFEFF甲\n\n乙\r\n丙'
  editor.file.loadSession('/review/replay.md', raw)
  await setMode('edit')
  editor.focusBlock(editor.getSession().blocks[0].id)
  editor.getCmView().dispatch({ changes: { from: 1, insert: '字' } })
  await setMode('source')
  const undone = editor.undo() && editor.file.captureSave().content
  await setMode('read')
  const clean = !editor.file.state().dirty
  const redone = editor.redo() && editor.file.captureSave().content
  await setMode('source')
  return [undone, clean, redone, editor.undo() && editor.file.captureSave().content]
}, ['\uFEFF甲\n\n乙\r\n丙', true, '\uFEFF甲字\n\n乙\r\n丙', '\uFEFF甲\n\n乙\r\n丙'])

await verify('源码档挂载失败恢复编辑档、聚焦选区和撤销栈，允许直接重试', async () => {
  const { editor, contentEl, setMode } = window.__it
  editor.file.loadSession('/review/mount.md', 'abc\n\n第二段')
  await setMode('edit')
  const id = editor.getSession().blocks[0].id
  editor.focusBlock(id)
  editor.getCmView().dispatch({ changes: { from: 3, insert: 'd' }, selection: { anchor: 3, head: 1 } })
  const append = contentEl.appendChild
  const failure = new Error('mount')
  contentEl.appendChild = function (child) {
    if (child.classList.contains('source-doc-host')) throw failure
    return append.call(this, child)
  }
  let failed = false
  try {
    await setMode('source')
  } catch (error) {
    if (error !== failure) throw error
    failed = true
  } finally {
    delete contentEl.appendChild
  }
  const view = editor.getCmView()
  const restored = [failed, editor.getViewMode(), editor.getSession().focusedId === id, !!view?.dom.isConnected,
    view?.state.selection.main.anchor, view?.state.selection.main.head, editor.file.captureDraft()]
  await setMode('source')
  const retried = [editor.isSourceMode(), contentEl.querySelectorAll('.cm-editor').length]
  return [restored, retried, editor.undo() && editor.file.captureDraft()]
}, [[true, 'edit', true, true, 3, 1, 'abcd\n\n第二段'], [true, 1], 'abc\n\n第二段'])

await verify('退出源码档时脏状态通知重开同路径，旧交接不再刷新新文档大纲', async () => {
  const { editor, setMode } = window.__it
  const path = '/review/reopen.md'
  editor.file.loadSession(path, 'old')
  await setMode('source')
  const id = editor.getSession().sessionId
  let outlines = 0
  const stop = editor.subscribeView({
    onModeChange() {}, refreshOutline() {}, resetOutline() {}, onStatus() {},
    restoreReadingPosition() {}, scheduleRecordPosition() {},
    renderOutline() { if (editor.getSession().sessionId !== id) outlines++ },
    onDirty() { if (editor.getSession().sessionId === id) editor.file.loadSession(path, 'new') },
  })
  await setMode('edit')
  stop()
  return [outlines, editor.file.captureDraft(), editor.isSourceMode(), editor.getViewMode()]
}, [1, 'new', false, 'edit'])

await verify('快速往返三档后只保留最后一档的视图，空文档与混合行尾保存不变', async () => {
  const { editor, setMode, contentEl } = window.__it
  const inputs = ['\uFEFF一\r\n\r\n二', 'one\n\ntwo', 'ab\r\ncd\n\nef', '', '  \r\n']
  const results = []
  for (const raw of inputs) {
    editor.file.loadSession('/review/round.md', raw)
    await editor.render()
    await Promise.all(Array.from({ length: 30 }, (_, i) => setMode(['source', 'edit', 'read'][i % 3])))
    await new Promise(resolve => requestAnimationFrame(resolve))
    const nodes = contentEl.querySelectorAll(':scope > .block')
    const blocks = editor.getSession().blocks
    const ordered = nodes.length === blocks.length && blocks.every((b, i) => editor.getBlockElement(b.id) === nodes[i])
    results.push([editor.getViewMode(), editor.file.captureSave().content === raw,
      editor.file.state().dirty, ordered, contentEl.querySelectorAll('.cm-editor').length])
  }
  return results
}, Array.from({ length: 5 }, () => ['read', true, false, true, 0]))

await browser.close()
