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

await browser.close()
