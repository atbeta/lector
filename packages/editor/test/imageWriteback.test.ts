import { expect, test } from 'bun:test'
import { DEFAULT_SETTINGS, parseBlocks } from '@lector/core'
import { createImageWriteback, type ImageIO } from '../src/imageWriteback.ts'
import { t } from '../src/i18n.ts'

const file = new File(['abc'], 'a.png')
const settings = { ...DEFAULT_SETTINGS, imageCommand: 'upload', imageUploadAuto: false, imageCopy: true }

function fixture(overrides: Partial<ImageIO> = {}) {
  const state = { sessionId: 1, baselineId: 0, revision: 0, path: '/notes/doc.md', mtimeMs: 1,
    dirty: false, saving: false, canRecover: true }
  const notices: string[] = []
  const changes: string[] = []
  let text = '正文'
  const images = createImageWriteback({
    editor: {
      file: { state: () => ({ ...state }) },
      operations: {
        insertAfterBlock() { throw new Error('unexpected block insertion') },
        editBlock(block, before, raw, label) {
          if (before !== block.raw) return false
          changes.push(label)
          block.raw = raw
          return true
        },
      },
      insertImageMarkdownAtCaret(md) { text += md },
      replaceInDocument(token, replacement) {
        if (!text.includes(token)) return false
        text = text.replace(token, () => replacement)
        return true
      },
    },
    io: {
      detectEnv: () => 'shell',
      async pickImageFiles() { return [file] },
      async readBytes() { return new Uint8Array() },
      async saveImage() { return { relative_path: 'images/a.png', abs_path: '/notes/images/a.png' } },
      async stageImage() { return null },
      async discardStagedImage() {},
      async runImageCommand() { return { ok: true, url: 'https://host/a.png' } },
      ...overrides,
    },
    getSettings: () => settings,
    prompt: async () => null,
    notify: message => notices.push(message),
  })
  return { images, state, notices, changes, text: () => text, setText(next: string) { text = next } }
}

test('未命名、浏览器和超限图片在插入占位前拒绝', async () => {
  const untitled = fixture()
  untitled.state.path = '未命名.md'
  const browser = fixture({ detectEnv: () => 'browser' })
  for (const f of [untitled, browser]) {
    await f.images.ingestImageFile(file, file.name)
    expect(f.text()).toBe('正文')
    expect(f.notices).toEqual([t('imageNeedFile')])
  }
  const f = fixture()
  const huge = new File([new Uint8Array(15 * 1024 * 1024 + 1)], 'huge.png')
  await f.images.ingestImageFile(huge, huge.name)
  expect(f.text()).toBe('正文')
  expect(f.notices).toEqual([t('imageTooLarge')])
})

test('另存为后旧相对地址不写入新路径，只清理本次占位', async () => {
  const f = fixture({
    async saveImage() {
      f.state.path = '/elsewhere/new.md'
      f.setText(f.text() + '后续输入')
      return { relative_path: 'images/a.png', abs_path: null }
    },
  })
  await f.images.ingestImageFile(file, file.name)
  expect(f.text()).toBe('正文后续输入')
  expect(f.notices).toEqual([t('imageDocChanged')])
})

test('失败只清除本次占位，并发完成的另一张图片仍在', async () => {
  const f = fixture({
    async saveImage(_path, name) {
      if (name === 'a.png') throw new Error('write failed')
      return { relative_path: 'images/b.png', abs_path: null }
    },
  })
  const first = f.images.ingestImageFile(file, file.name)
  const second = f.images.ingestImageFile(new File(['other'], 'b.png'), 'b.png')
  expect(f.text().match(/lector-upload:/g)).toHaveLength(2)
  await Promise.all([first, second])
  expect(f.text()).toBe('正文![](images/b.png)')
  expect(f.notices[0]).toContain('write failed')
})

test('占位被用户删除后，完成回调不会重新插图', async () => {
  const f = fixture()
  const pending = f.images.ingestImageFile(file, file.name)
  f.setText('手动修改')
  await pending
  expect(f.text()).toBe('手动修改')
  expect(f.notices).toEqual([])
})

test('手动上传只替换目标地址并登记一次撤销', async () => {
  const f = fixture()
  const block = parseBlocks('![a](one.png) ![b](two.png "title")')[0]!
  await f.images.target(block, 1).upload('/two.png')
  expect(block.raw).toBe('![a](one.png) ![b](https://host/a.png "title")')
  expect(f.changes).toEqual([t('imageUndoUpload')])
  expect(f.notices).toEqual([t('imageUploaded')])
})

test('等待手动上传时重排图片，旧结果不能覆盖新地址', async () => {
  const block = parseBlocks('![a](a.png)')[0]!
  const f = fixture({
    async runImageCommand() {
      block.raw = '![b](b.png) ' + block.raw
      return { ok: true, url: 'https://host/a.png' }
    },
  })
  await f.images.target(block, 0).upload('/a.png')
  expect(block.raw).toBe('![b](b.png) ![a](a.png)')
  expect(f.changes).toEqual([])
  expect(f.notices).toEqual([t('imageDocChanged')])
})

test('旧会话的上传失败和替换选择器异常不在新文档弹提示', async () => {
  const f = fixture({
    async runImageCommand() { f.state.sessionId++; throw new Error('timeout') },
    async pickImageFiles() { f.state.sessionId++; throw new Error('cancelled') },
  })
  const block = parseBlocks('![a](a.png)')[0]!
  await f.images.target(block, 0).upload('/a.png')
  await f.images.target(block, 0).replace()
  expect(f.changes).toEqual([])
  expect(f.notices).toEqual([])
})

test('图片菜单在选择器返回前失效时不插入占位，也不落盘', async () => {
  let editable = true
  let saves = 0
  const f = fixture({
    async pickImageFiles() { editable = false; return [file] },
    async saveImage() { saves++; return { relative_path: 'a.png', abs_path: null } },
  })
  await f.images.pickAndInsert({ type: 'caret' }, () => editable)
  expect(f.text()).toBe('正文')
  expect(saves).toBe(0)
})

test('图片菜单启动上传后切入阅读档，完成时不改正文或登记撤销', async () => {
  let editable = true
  const f = fixture({
    async runImageCommand() {
      editable = false
      return { ok: true, url: 'https://host/a.png' }
    },
  })
  const block = parseBlocks('![a](a.png)')[0]!
  await f.images.target(block, 0, () => editable).upload('/a.png')
  expect(block.raw).toBe('![a](a.png)')
  expect(f.changes).toEqual([])
  expect(f.notices).not.toContain(t('imageUploaded'))
})

test('菜单批量选图时切回阅读档，首张完成写回，后续图片不再插入', async () => {
  let editable = true
  const f = fixture({
    async pickImageFiles() { return [file, new File(['def'], 'b.png')] },
    async saveImage(_path, name) {
      editable = false
      return { relative_path: name, abs_path: null }
    },
  })
  await f.images.pickAndInsert({ type: 'caret' }, () => editable)
  expect(f.text()).toBe('正文![](a.png)')
})
