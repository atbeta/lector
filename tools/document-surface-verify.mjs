// 经编辑器和文件入口驱动三种真实承载，验证同一组正文操作与写盘快照的约定。
import assert from 'node:assert/strict'
import { exitSkipped, launchBrowser } from './browser.mjs'
import { mountControllers } from './controller-fixture.mjs'

const browser = await launchBrowser()
if (!browser) exitSkipped('正文承载', process.argv.includes('--strict'))
const url = process.argv[2] ?? 'http://localhost:5199/'

async function verify(name, run, expected, arg) {
  const page = await browser.newPage()
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  try {
    await page.goto(url + '?doc=empty')
    await page.waitForSelector('.empty-new')
    await page.evaluate(mountControllers)
    assert.deepEqual(await page.evaluate(run, arg), expected)
    assert.deepEqual(errors, [])
    console.log('PASS', name)
  } catch (error) {
    console.error('FAIL', name, error)
    process.exitCode = 1
  } finally {
    await page.close()
  }
}

for (const kind of ['blocks', 'source', 'large']) {
  await verify(kind + ' 粘贴使用原选区和实际换行偏移，保存期间继续输入，同路径重开隔离旧回调', async kind => {
    const { editor, contentEl, setMode } = window.__it
    const path = '/review/surface.md'
    const raw = '\uFEFFabcd\r\n\r\nend'
    const open = async () => {
      editor.file.loadSession(path, raw, 1, kind === 'large' ? 22000000 : undefined)
      await setMode(kind === 'blocks' ? 'edit' : 'source')
      if (kind === 'blocks') editor.focusBlock(editor.getSession().blocks[0].id)
      return editor.getCmView()
    }
    const view = await open()
    const scroll = editor.activeScroller() === (kind === 'blocks' ? contentEl : view.scrollDOM)
    view.dispatch({ selection: { anchor: 3, head: 1 } })
    const paste = editor.capturePaste()
    paste('甲\r\n乙')
    const caret = view.state.selection.main.head
    const write = editor.file.captureSave()
    const empty = editor.replaceInDocument('', '不能插入')
    const replaced = editor.replaceInDocument('乙', '$&-$$')
    const receipt = write.commit(path, 2)
    const next = editor.file.captureSave()
    const stalePaste = editor.capturePaste()
    await open()
    stalePaste('旧文档')
    return [scroll, caret, write.content, empty, replaced, receipt, next.content,
      next.commit(path, 3), editor.file.captureSave().content, editor.file.state().dirty]
  }, [true, 4, '\uFEFFa甲\r\n乙d\r\n\r\nend', false, true, 'dirty',
    '\uFEFFa甲\r\n$&-$$d\r\n\r\nend', 'stale', '\uFEFFabcd\r\n\r\nend', false], kind)
}

await verify('多个块含同一占位时按文档顺序替换，后面的聚焦块保留选区和编辑器', async () => {
  const { editor, setMode } = window.__it
  editor.file.loadSession('/review/duplicate.md', 'TOKEN\r\n\r\nTOKEN')
  await setMode('edit')
  editor.focusBlock(editor.getSession().blocks.at(-1).id)
  const view = editor.getCmView()
  view.dispatch({ selection: { anchor: 2 } })
  const changed = editor.replaceInDocument('TOKEN', '$&\r\n$$')
  await editor.render()
  return [changed, editor.file.captureSave().content, view === editor.getCmView(),
    view.state.doc.toString(), view.state.selection.main.head]
}, [true, '$&\r\n$$\r\n\r\nTOKEN', true, 'TOKEN', 2])

await verify('大文件跨分段的多行命中只替换一次，定位不复制全文，替换保留撤销与重做', () => {
  const { editor } = window.__it
  const prefix = 'abcdefghij\n'.repeat(1489) + 'abc'
  const raw = prefix + 'TO\nKEN\nTO\nKEN'
  editor.file.loadSession('/review/large.md', raw, 1, 22000000)
  const view = editor.getCmView()
  const doc = view.state.doc
  let copies = 0
  const original = doc.toString
  doc.toString = function () {
    copies++
    return original.call(this)
  }
  let changed
  try {
    changed = editor.replaceInDocument('TO\r\nKEN', '图')
  } finally {
    delete doc.toString
  }
  const edited = prefix + '图\nTO\nKEN'
  return [editor.isLarge(), changed, copies, editor.file.captureSave().content === edited,
    editor.undo(), editor.file.captureSave().content === raw, editor.redo(), editor.file.captureSave().content === edited]
}, [true, true, 0, true, true, true, true, true])

await verify('源码档取快照后切回块档继续修改，旧回执不清脏；切回源码档能接收块档快照', async () => {
  const { editor, setMode } = window.__it
  editor.file.loadSession('/review/save.md', '\uFEFF甲\r\n乙\n丙', 1)
  await setMode('source')
  editor.replaceInDocument('乙', 'first')
  const first = editor.file.captureSave()
  const stalePaste = editor.capturePaste()
  await setMode('read')
  editor.replaceInDocument('first', 'next')
  const old = first.commit(first.path, 2)
  const second = editor.file.captureSave()
  await setMode('source')
  stalePaste('旧选区')
  const latest = second.commit(second.path, 3)
  return [first.content, old, second.content, latest, editor.file.captureDraft(), editor.file.state().dirty]
}, ['\uFEFF甲\r\nfirst\n丙', 'dirty', '\uFEFF甲\r\nnext\n丙', 'clean', '\uFEFF甲\r\nnext\n丙', false])

await verify('文末同值替换排空渐进解析，补画末块且不产生修订或草稿通知', async () => {
  const { editor } = window.__it
  const raw = ('a'.repeat(1000) + '\r\n\r\n').repeat(128) + 'TOKEN'
  editor.file.loadSession('/review/pending.md', raw)
  const session = editor.getSession()
  const pending = session.blocks.at(-1).kind === 'pending'
  let notices = 0
  const stop = editor.file.onContentChange(() => { notices++ })
  const found = editor.replaceInDocument('TOKEN', 'TOKEN')
  await new Promise(resolve => requestAnimationFrame(resolve))
  stop()
  const last = session.blocks.at(-1)
  return [pending, found, last.raw, !!editor.getBlockElement(last.id)?.isConnected,
    notices, session.revision, session.dirty, editor.file.captureSave().content === raw]
}, [true, true, 'TOKEN', true, 0, 0, false, true])

await verify('块档多行目标按内部行尾定位，写盘时只补一次 BOM 和 CRLF', async () => {
  const { editor, setMode } = window.__it
  editor.file.loadSession('/review/newlines.md', '\uFEFF甲\r\n乙\r\n\r\n末段')
  await setMode('edit')
  const drafts = []
  const stop = editor.file.onContentChange(() => drafts.push(editor.file.captureDraft()))
  const replaced = editor.replaceInDocument('甲\r\n乙', 'A\r\nB')
  stop()
  const saved = editor.file.captureSave()
  return [replaced, drafts, saved.content, saved.commit(saved.path, 2), editor.file.state().dirty]
}, [true, ['\uFEFFA\r\nB\r\n\r\n末段'], '\uFEFFA\r\nB\r\n\r\n末段', 'clean', false])

for (const action of ['focus', 'defocus']) {
  await verify(action + ' 结算期间同路径重开，旧操作不能接管新文档的焦点', async action => {
    const { editor, setMode } = window.__it
    const path = '/review/refocus.md'
    editor.file.loadSession(path, 'old\n\nend')
    await setMode('edit')
    const session = editor.getSession()
    editor.focusBlock(session.blocks[0].id)
    const stop = editor.subscribeView({
      refreshOutline() {},
      onDirty() {
        stop()
        editor.file.loadSession(path, 'new\n\nfin')
        editor.focusBlock(session.blocks[0].id, { mode: 'pos', pos: 2 })
      },
    })
    if (action === 'focus') editor.focusBlock(session.blocks.at(-1).id)
    else editor.defocus()
    await editor.render()
    const view = editor.getCmView()
    return [session.focusedId === session.blocks[0].id, view?.state.doc.toString(),
      view?.state.selection.main.head, editor.file.captureSave().content]
  }, [true, 'new', 2, 'new\n\nfin'], action)
}

await verify('首屏绘制前请求的偏移在挂载时生效，上下跨块保持光标列', async () => {
  const { editor, setMode, contentEl } = window.__it
  contentEl.style.cssText = 'position:fixed;inset:0;z-index:1000'
  await setMode('edit')
  editor.file.loadSession('/review/column.md', 'abcd1\n\nabcd2')
  const first = editor.getSession().blocks[0]
  editor.focusBlock(first.id, { mode: 'pos', pos: 2 })
  await editor.render()
  const original = editor.getCmView().state.selection.main.head
  async function arrow(key) {
    const view = editor.getCmView()
    view.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
    await new Promise(resolve => setTimeout(resolve, 0))
    await new Promise(resolve => requestAnimationFrame(resolve))
    const next = editor.getCmView()
    return [next.state.doc.toString(), next.state.selection.main.head, next.hasFocus]
  }
  return [original, await arrow('ArrowDown'), await arrow('ArrowUp')]
}, [2, ['abcd2', 2, true], ['abcd1', 2, true]])

await verify('延迟点击和跨块按键不覆盖后来设置的选区', async () => {
  const { editor, setMode } = window.__it
  editor.file.loadSession('/review/caret.md', 'abcd\n\nnext')
  await setMode('edit')
  const first = editor.getSession().blocks[0]
  editor.focusBlock(first.id, { mode: 'coords', x: 0, y: 0 })
  const view = editor.getCmView()
  view.dispatch({ selection: { anchor: 2, head: 1 } })
  await new Promise(resolve => requestAnimationFrame(resolve))
  const { anchor, head } = view.state.selection.main
  editor.focusBlock(first.id, { mode: 'end' })
  const key = new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true })
  view.contentDOM.dispatchEvent(key)
  view.dispatch({ selection: { anchor: 1 } })
  await new Promise(resolve => setTimeout(resolve, 0))
  return [anchor, head, key.defaultPrevented, editor.getCmView() === view, view.state.selection.main.head]
}, [2, 1, true, true, 1])

await verify('跨空白缝后同帧切回，恢复选区及双向历史，只保留一个编辑器', async () => {
  const { editor, contentEl, setMode } = window.__it
  editor.file.loadSession('/review/handoff.md', 'ab\r\n\r\ncd')
  await setMode('edit')
  const first = editor.getSession().blocks[0]
  editor.focusBlock(first.id, { mode: 'end' })
  const view = editor.getCmView()
  view.dispatch({ changes: { from: 2, insert: 'c' }, selection: { anchor: 3 }, userEvent: 'input' })
  view.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }))
  await new Promise(resolve => setTimeout(resolve, 0))
  const next = editor.getCmView()
  editor.focusBlock(first.id)
  const back = editor.getCmView()
  const head = back.state.selection.main.head
  const undone = editor.undo() && editor.file.captureSave().content
  editor.defocus()
  editor.focusBlock(first.id)
  const redone = editor.redo() && editor.file.captureSave().content
  await new Promise(resolve => requestAnimationFrame(resolve))
  return [next.state.doc.toString(), next.state.selection.main.head, back !== view,
    head, undone, redone, contentEl.querySelectorAll('.cm-editor').length]
}, ['cd', 0, true, 3, 'ab\r\n\r\ncd', 'abc\r\n\r\ncd', 1])

await verify('延迟坐标定位不能抢走其他控件刚获得的焦点', async () => {
  const { editor, setMode } = window.__it
  editor.file.loadSession('/review/control.md', 'abcd')
  await setMode('edit')
  editor.focusBlock(editor.getSession().blocks[0].id, { mode: 'coords', x: 1, y: 1 })
  const input = document.createElement('input')
  document.body.appendChild(input)
  input.focus()
  await new Promise(resolve => requestAnimationFrame(resolve))
  return document.activeElement === input
}, true)

await verify('实时预览挂载失败释放已建的编辑器，重画仍能接回历史', async () => {
  const { editor, setMode, contentEl } = window.__it
  const raw = '```mermaid\ngraph TD\nA-->B\n```'
  editor.file.loadSession('/review/panel.md', raw)
  await setMode('edit')
  const block = editor.getSession().blocks[0]
  editor.focusBlock(block.id)
  editor.getCmView().dispatch({ changes: { from: raw.indexOf('B'), insert: 'C' } })
  editor.defocus()
  const el = editor.getBlockElement(block.id)
  const append = el.appendChild
  const failure = new Error('panel mount')
  el.appendChild = function (child) {
    if (child.classList.contains('mermaid-live')) throw failure
    return append.call(this, child)
  }
  let failed = false
  try {
    editor.focusBlock(block.id)
  } catch (error) {
    if (error !== failure) throw error
    failed = true
  } finally {
    delete el.appendChild
  }
  const released = !editor.getCmView() && !contentEl.querySelector('.cm-editor')
  await editor.render()
  return [failed, released, contentEl.querySelectorAll('.mermaid-live').length,
    editor.undo(), editor.file.captureSave().content === raw]
}, [true, true, 1, true, true])

await browser.close()
