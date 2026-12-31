import { expect, test } from 'bun:test'
import { markdownFromClipboard } from '../src/cmPaste.ts'

function clipboard(html: string, plain: string) {
  return { getData: (type: string) => type === 'text/html' ? html : plain }
}

test('无 HTML 或没有可转换的内容时交给原生粘贴', () => {
  expect(markdownFromClipboard(null)).toBeNull()
  expect(markdownFromClipboard(clipboard('', 'plain'))).toBeNull()
  expect(markdownFromClipboard(clipboard('<span></span>', 'plain'))).toBeNull()
})

test('只有空白变化时保留原生文本，避免空格和换行丢失', () => {
  expect(markdownFromClipboard(clipboard('<p>a b</p>', ' a\t\r\nb '))).toBeNull()
})

test('保留富文本结构，没有纯文本时也能粘贴', () => {
  expect(markdownFromClipboard(clipboard('<strong>甲</strong>', '甲'))).toBe('**甲**')
  expect(markdownFromClipboard(clipboard('<p>甲</p><p>乙</p>', ''))).toBe('甲\n\n乙')
})

test('选词粘贴 URL 优先于附带的 HTML，空选区仍按富文本转换', () => {
  const data = clipboard('<strong>Title</strong>', 'https://example.org')
  expect(markdownFromClipboard(data, '词')).toBe('[词](https://example.org)')
  expect(markdownFromClipboard(data)).toBe('**Title**')
})
