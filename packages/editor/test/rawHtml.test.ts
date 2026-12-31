import { expect, test } from 'bun:test'
import { renderHtmlImg } from '../src/rawHtml.ts'

test('HTML 图片只保留白名单属性，实体只解码一次，尺寸按整数输出', () => {
  const tag = '<p><IMG src="https://x.cn/?a=1&amp;b=2" alt="&quot;&lt;x&gt;" width="030px" height=100 /></p>'
  expect(renderHtmlImg(tag)).toBe(
    '<img src="https://x.cn/?a=1&amp;b=2" alt="&quot;&lt;x&gt;" loading="lazy" decoding="async"' +
    ' width="30" height="100" data-html-img="1" />',
  )
})

test('HTML 图片拒绝重复、未知、残缺属性和无效尺寸', () => {
  for (const extra of ['SRC="a"', '__proto__="x"', 'alt', 'alt="a"width="1"', '/ alt="a"',
    'width="0"', 'height="10001"', 'width="20%"', 'height="-1"']) {
    expect(renderHtmlImg('<img src="https://x.cn" ' + extra + '>'), extra).toBeNull()
  }
  expect(renderHtmlImg('<img src="lector-file://localhost/a">')).toBeNull()
  expect(renderHtmlImg('<img src="file&#58;foo">')).toBeNull()
})

test('无引号的图片路径和数字宽度与自闭合斜杠分开解析', () => {
  const html = renderHtmlImg('<img src=https://x.cn/images/logo.png width=120/>')
  expect(html).toContain('src="https://x.cn/images/logo.png"')
  expect(html).toContain('width="120"')
})
