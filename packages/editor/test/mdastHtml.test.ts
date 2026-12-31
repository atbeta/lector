// 数字列判据：表格里最常用也最容易被忽略的排版规则。
// 只测判据本身（渲染层的行为由 ui-verify 的表格断言兜住），
// 重点是别把"日期/编号/带文字的格子"误判成数字。
import { expect, test } from 'bun:test'
import { createMdastRenderer } from '../src/mdastHtml.ts'
import { isNumericCell } from '../src/markdownBlocks.ts'
import { looksLikeMath } from '../src/mathPreview.ts'
import { parseBlocks } from '@lector/core'
import { setAssetResolver } from '../src/asset.ts'

const syntax = { math: true, markHighlight: true, emojiShortcodes: true }

function renderMd(md: string, options: Partial<typeof syntax> = {}): string {
  const { renderBlockHtml } = createMdastRenderer({ ...syntax, ...options })
  return parseBlocks(md)
    .map((b) => renderBlockHtml(b.mdast, b.raw))
    .join('')
}

test('纯数字与常见单位算数字', () => {
  for (const s of ['1', '-3', '+2.5', '1,234', '1,234.56', '42%', '120ms', '3.6 GB', '18px', '5 次', '2 小时', '~150 MB', '≈3.6 GB', '±5%']) {
    expect(isNumericCell(s)).toBe(true)
  }
})

test('日期、混合文本、空串不算数字', () => {
  for (const s of ['', '  ', '2026-09-14', 'v0.12.1', '第 3 章', 'N/A', '约 5 分钟', '1 个文件', '中文']) {
    expect(isNumericCell(s)).toBe(false)
  }
})

test('过长内容不判数字', () => {
  expect(isNumericCell('1'.repeat(25))).toBe(false)
})

test('looksLikeMath 把被 micromark 误判的货币/区间当普通文本', () => {
  // 这些本不是公式，micromark-extension-math 却把它们解成 inlineMath
  //（实测 value：`5 - `、`5-`、`100 到 `）。守卫应识别为「非公式」。
  for (const s of ['5 - ', '5-', '100 到 ', '10,000', '0.5', '2:30', '大约 3 次']) {
    expect(looksLikeMath(s), s).toBe(false)
  }
})

test('looksLikeMath 把真公式判成数学', () => {
  for (const s of ['x^2', 'E=mc^2', '\\frac{1}{2}', 'a_b', '\\sum_{i=1}^n i', 'x^{2}', 'f(x) = 2x']) {
    expect(looksLikeMath(s), s).toBe(true)
  }
})

test('脚注：引用与定义都能在预览里看到（不再隐身）', () => {
  const md = '正文引用[^1]和[^two]。\n\n[^1]: 第一条脚注。\n\n[^two]: 第二条脚注。\n'
  const html = renderMd(md)
  // 引用 → 上标链接（不带方括号，GitHub 同款），指向定义锚点；id 供跳回
  expect(html).toContain('<sup class="footnote-ref" id="fnref-1"><a href="#fn-1">1</a></sup>')
  expect(html).toContain('<sup class="footnote-ref" id="fnref-two"><a href="#fn-two">two</a></sup>')
  // 定义 → 内容可见、带锚点、带序号、带 ↩ 跳回链接
  expect(html).toContain('id="fn-1"')
  expect(html).toContain('第一条脚注')
  expect(html).toContain('id="fn-two"')
  expect(html).toContain('第二条脚注')
  expect(html).toContain('<a class="footnote-backref" href="#fnref-1"')
})

test('==高亮==：默认渲染成 mark，关掉后原样显示两个等号', () => {
  const md = '前文 ==重点== 后文'
  expect(renderMd(md)).toContain('<mark class="html-mark">重点</mark>')
  const off = renderMd(md, { markHighlight: false })
  expect(off).toContain('==重点==')
  expect(off).not.toContain('<mark')
})

test('内联公式：默认渲染成 math，关掉后原样显示美元符号', () => {
  const md = '公式 $x^2$ 与价格 $5'
  expect(renderMd(md)).toContain('math-inline')
  const off = renderMd(md, { math: false })
  expect(off).toContain('$x^2$')
  expect(off).not.toContain('math-inline')
})

test('HTML <mark>：无属性放行，关掉后露出标签源码', () => {
  const md = '前文 <mark>重点</mark> 后文'
  expect(renderMd(md)).toContain('<mark class="html-mark">重点</mark>')
  const off = renderMd(md, { markHighlight: false })
  expect(off).toContain('&lt;mark&gt;重点&lt;/mark&gt;')
  expect(off).not.toContain('<mark class="html-mark">')
})

test('HTML <mark> 带属性：转义降级', () => {
  const html = renderMd('前文 <mark class="x">重点</mark> 后文')
  expect(html).not.toContain('<mark class="html-mark">')
  expect(html).toContain('&lt;mark')
})

test('HTML <mark> 里的加粗仍按 markdown 渲染', () => {
  expect(renderMd('x <mark>**粗**</mark> y')).toContain(
    '<mark class="html-mark"><strong>粗</strong></mark>',
  )
})

test('HTML <img>：行内与块级走 resolveImageSrc，带 data-html-img', () => {
  setAssetResolver((raw) => `resolved:${raw}`)
  try {
    const inline = renderMd('看 <img src="a.png" alt="图"> 完')
    expect(inline).toContain(
      '<img src="resolved:a.png" alt="图" loading="lazy" decoding="async" data-html-img="1" />',
    )
    const block = renderMd('<img src="b.png" alt="块" width="120" height="80">')
    expect(block).toContain('src="resolved:b.png"')
    expect(block).toContain('width="120"')
    expect(block).toContain('height="80"')
    expect(block).toContain('data-html-img="1"')
    expect(block).not.toContain('<pre class="preform">')
    const inP = renderMd('<p><img src="c.png" alt="包"></p>')
    expect(inP).toContain('src="resolved:c.png"')
    expect(inP).toContain('data-html-img="1"')
  } finally {
    setAssetResolver(null)
  }
})

test('图片默认档：loading=lazy + decoding=async（解码离开主线程、取图排到视口临近）', () => {
  setAssetResolver((raw) => `resolved:${raw}`)
  try {
    const md = renderMd('![甲](a.png)\n\n![乙](b.png)')
    const imgs = [...md.matchAll(/<img[^>]*>/g)].map((m) => m[0])
    expect(imgs.length).toBe(2)
    for (const tag of imgs) {
      expect(tag).toContain('loading="lazy"')
      expect(tag).toContain('decoding="async"')
    }
  } finally {
    setAssetResolver(null)
  }
})

test('GitHub emoji 短代码：预览换成字符，行内代码不展开', () => {
  expect(renderMd('基础：:smile: :rocket:')).toContain('😄')
  expect(renderMd('基础：:smile: :rocket:')).toContain('🚀')
  expect(renderMd('状态：:white_check_mark: :x:')).toContain('✅')
  expect(renderMd('`:smile:`')).toContain(':smile:')
  expect(renderMd('`:smile:`')).not.toContain('😄')
  const off = renderMd('基础：:smile:', { emojiShortcodes: false })
  expect(off).toContain(':smile:')
  expect(off).not.toContain('😄')
})

test('HTML <img> 危险属性/协议：转义降级', () => {
  for (const src of [
    '<img src="a.png" onerror="alert(1)">',
    '<img src="javascript:alert(1)">',
    '<img src="a.png" style="width:1px">',
    '<img src="a.png" srcset="x">',
    '<img src="file:///etc/passwd">',
  ]) {
    const html = renderMd(`x ${src} y`)
    expect(html, src).not.toMatch(/<img src=/)
    expect(html, src).toContain('&lt;img')
  }
})

test('表格：GFM 对齐语法生效，未标注的列才回退数字右对齐', () => {
  const md = [
    '| 名称 | 居中 | 右 | 左 | 数量 |',
    '| :--- | :---: | ---: | :--- | --- |',
    '| a | b | c | 1 | 10 |',
    '| e | f | g | 2 | 22 |',
  ].join('\n')
  const html = renderMd(md)
  // 表头跟着列对齐
  expect(html).toContain('<th data-align="left">名称</th>')
  expect(html).toContain('<th data-align="center">居中</th>')
  expect(html).toContain('<th data-align="right">右</th>')
  expect(html).toContain('<th data-align="left">左</th>')
  // 「数量」列没写冒号（align=null）：整列是数字 → 回退右对齐
  expect(html).toContain('<th data-align="right">数量</th>')
  // 单元格：显式对齐优先，显式左对齐的列即使内容是数字也不右对齐
  expect(html).toContain('<td data-align="center">b</td>')
  expect(html).toContain('<td data-align="right">c</td>')
  expect(html).toContain('<td data-align="left">1</td>')
  expect(html).toContain('<td data-align="right">22</td>')
})

function renderWithDefinitions(md: string): string {
  const blocks = parseBlocks(md)
  const { renderBlockHtml, setLinkDefinitions } = createMdastRenderer(syntax)
  setLinkDefinitions(blocks)
  return blocks.map((b) => renderBlockHtml(b.mdast, b.raw)).join('')
}

test('引用式链接按跨块定义渲染成链接，文字不丢', () => {
  const html = renderWithDefinitions(
    'see [docs][d], [x][] and [Y] end\n\n[d]: https://a.com "文档"\n[x]: https://b.com\n[y]: https://c.com\n',
  )
  expect(html).toContain('<a href="https://a.com" data-tip="文档">docs</a>')
  expect(html).toContain('<a href="https://b.com">x</a>')
  // label 大小写不敏感：[Y] 命中 [y] 的定义
  expect(html).toContain('<a href="https://c.com">Y</a>')
  expect(html).toContain(' end')
})

test('引用式图片按定义渲染', () => {
  const html = renderWithDefinitions('![logo][l]\n\n[l]: https://a.com/l.png\n')
  expect(html).toContain('<img src="https://a.com/l.png" alt="logo" loading="lazy" decoding="async" />')
})

test('重复定义首个生效；危险协议仍降级为纯文本', () => {
  const html = renderWithDefinitions('[a][k] [b][j]\n\n[k]: https://first.com\n[k]: https://second.com\n[j]: javascript:alert(1)\n')
  expect(html).toContain('<a href="https://first.com">a</a>')
  expect(html).not.toContain('second.com')
  expect(html).toContain('<span>b</span>')
})

test('分批追加定义与一次重建结果相同，重复 label 首个生效', () => {
  const blocks = parseBlocks('[a][k]\n\n[k]: https://first.com\n\n[k]: https://second.com\n')
  const { renderBlockHtml, addLinkDefinitions, setLinkDefinitions } = createMdastRenderer(syntax)
  expect(addLinkDefinitions([blocks[0]!])).toBe(false)
  expect(addLinkDefinitions(blocks.slice(1, 3))).toBe(true)
  expect(addLinkDefinitions(blocks.slice(3))).toBe(false)
  const incremental = renderBlockHtml(blocks[0]!.mdast, blocks[0]!.raw)
  expect(setLinkDefinitions(blocks)).toBe(false)
  expect(renderBlockHtml(blocks[0]!.mdast, blocks[0]!.raw)).toBe(incremental)
  expect(incremental).toContain('https://first.com')
})

test('定义表缺条目时引用还原成源码', () => {
  const [para] = parseBlocks('[docs][d]\n\n[d]: https://a.com\n')
  const { renderBlockHtml } = createMdastRenderer(syntax)
  expect(renderBlockHtml(para!.mdast, para!.raw)).toContain('[docs][d]')
})

test('四空格缩进的附录按标题和表格渲染，不再整段变成代码', () => {
  const md = [
    '## 7.2 未决问题',
    '',
    '| # | 问题 | 状态 |',
    '|---|---|---|',
    '| 8 | 设计侧约束 | 待定 |',
    '',
    '    ---',
    '',
    '    ## 附录 A：术语表（修订）',
    '',
    '    | 术语 | 定义 |',
    '    |---|---|',
    '    | UCD | 团队 |',
    '',
  ].join('\n')
  const { renderBlockHtml } = createMdastRenderer(syntax)
  const html = parseBlocks(md)
    .filter((b) => !(b.kind === 'unknown' && b.raw.trim() === ''))
    .map((b) => renderBlockHtml(b.mdast, b.raw))
    .join('')
  expect(html).toContain('<h2>附录 A：术语表（修订）</h2>')
  expect(html).toContain('<hr />')
  expect(html).toContain('<table>')
  expect(html).toContain('UCD')
  expect(html).not.toContain('## 附录')
  expect(html).not.toContain('<pre')
})

test('setLinkDefinitions 只在定义有变时报告变化', () => {
  const blocks = parseBlocks('[a][k]\n\n[k]: https://a.com\n')
  const { setLinkDefinitions } = createMdastRenderer(syntax)
  expect(setLinkDefinitions(blocks)).toBe(true)
  expect(setLinkDefinitions(blocks)).toBe(false)
  expect(setLinkDefinitions(parseBlocks('[a][k]\n\n[k]: https://b.com\n'))).toBe(true)
})

// 软换行（源码单换行）在所有块里都原样保留成 HTML 文本里的 `\n`；
// 显示成换行还是空格由 CSS 的 white-space 决定（阅读/导出两个偏好，见 reader.css）。
// 这样引用、列表、脚注和普通段落走同一条规则，不再按块类型特判。
test('引用块里的软换行保留为文本换行', () => {
  const html = renderMd('> 仓库：abc\n> 时间：2026-11-11\n> 环境：npm run dev:debug')
  expect(html).toContain('<blockquote>')
  expect(html).toContain('仓库：abc\n时间：2026-11-11\n环境：npm run dev:debug')
})

test('普通段落里的软换行也保留为文本换行（默认显示由 CSS 合并）', () => {
  const html = renderMd('给 Windows 与 macOS 的 Markdown 编辑器。磁盘上的 .md 是唯一权威：打开即读，\n就地编辑，保存写回同一路径。')
  expect(html).not.toContain('<br />')
  expect(html).toContain('打开即读，\n就地编辑')
})

test('独立的纯 br 块渲染空行，混有其他内容或属性的 HTML 块继续转义', () => {
  expect(renderMd('<br />')).toBe('<br />')
  expect(renderMd('<br>\n<BR/>')).toBe('<br /><br />')
  expect(renderMd('<br onclick="x">')).toContain('&lt;br')
  expect(renderMd('<br>\n<script>alert(1)</script>')).toContain('&lt;script&gt;')
  expect(renderMd('| A<br/>B |\n|---|\n| 甲<br />乙 |')).toContain('<td>甲<br />乙</td>')
})

test('硬换行（行尾两空格）在段落里照旧换行，不受上面那条影响', () => {
  const html = renderMd('第一行  \n第二行')
  expect(html).toContain('第一行<br />第二行')
})

test('引用里嵌的列表同样保留软换行', () => {
  const html = renderMd('> - 甲\n> - 乙')
  expect(html).toContain('<blockquote>')
  expect(html).toContain('<li>')
  expect(html).toContain('甲')
  expect(html).toContain('乙')
})

test('引用里的行内标记不因保留换行而破相', () => {
  const html = renderMd('> **粗**：说明\n> `code`：示例')
  expect(html).toContain('<strong>粗</strong>')
  expect(html).toContain('<code>code</code>')
  expect(html).toContain('说明\n')
  expect(html).not.toContain('<br />')
})

test('GFM Alerts 五类提示块正确渲染且去掉字面标记', () => {
  const cases = [
    ['NOTE', 'callout-note', '说明'],
    ['TIP', 'callout-tip', '提示'],
    ['IMPORTANT', 'callout-important', '重要'],
    ['WARNING', 'callout-warning', '注意'],
    ['CAUTION', 'callout-caution', '警示'],
  ] as const
  for (const [tag, cls, label] of cases) {
    const html = renderMd(`> [!${tag}]\n> 正文内容`)
    expect(html).toContain(`class="callout ${cls}"`)
    expect(html).toContain(`<span>${label}</span>`)
    expect(html).toContain('<p>正文内容</p>')
    expect(html).not.toContain(`[!${tag}]`)
  }
})

test('GFM Alerts 支持大小写不敏感、多段、行内样式与硬换行', () => {
  const rich = renderMd('> [!tip]\n> **强调**与`code`')
  expect(rich).toContain('callout-tip')
  expect(rich).toContain('<strong>强调</strong>与<code>code</code>')

  const multi = renderMd('> [!WARNING]\n>\n> 第一段\n>\n> 第二段')
  expect(multi).toContain('callout-warning')
  expect(multi).toContain('<p>第一段</p><p>第二段</p>')

  const hard = renderMd('> [!CAUTION]  \n> 危险操作')
  expect(hard).toContain('callout-caution')
  expect(hard).toContain('<p>危险操作</p>')
  expect(hard).not.toContain('<br />')
})

test('非标准 Alert 形态保持普通引用块（不误判）', () => {
  const sameLine = renderMd('> [!NOTE] 同行文字不算提示块')
  expect(sameLine).not.toContain('callout')
  expect(sameLine).toContain('[!NOTE] 同行文字不算提示块')

  const sameLineBold = renderMd('> [!NOTE] **同行粗体**')
  expect(sameLineBold).not.toContain('callout')

  const unknown = renderMd('> [!CUSTOM]\n> 未知类型')
  expect(unknown).not.toContain('callout')
  expect(unknown).toContain('[!CUSTOM]')
})

test('货币区间保留美元符号，关闭公式也不加载 KaTeX', () => {
  expect(renderMd('价格 $5 - $10')).toBe('<p>价格 $5 - $10</p>')
  const renderer = createMdastRenderer({ ...syntax, math: false })
  const blocks = parseBlocks('公式 $x$\n\n$$\nx < y\n$$')
  expect(renderer.preRenderMath(blocks)).toBeUndefined()
  const html = blocks.map(b => renderer.renderBlockHtml(b.mdast, b.raw)).join('')
  expect(html).toContain('公式 $x$')
  expect(html).toContain('math-raw">$$x &lt; y$$')
})

test('两个预览的语法偏好和定义互不影响，重置只清本篇定义', () => {
  const first = createMdastRenderer(syntax)
  const second = createMdastRenderer(syntax)
  const blocks = parseBlocks('==a== :smile: $x$ [docs][k]\n\n[k]: https://a.cn')
  const paragraph = blocks[0]!
  const render = (renderer: typeof first) => renderer.renderBlockHtml(paragraph.mdast, paragraph.raw)
  first.setLinkDefinitions(blocks)
  second.setLinkDefinitions(parseBlocks('[k]: https://b.cn'))
  second.configure({ markHighlight: false, math: false, emojiShortcodes: false })
  expect(render(first)).toContain('<mark class="html-mark">a</mark> 😄 <span class="math math-inline">x</span>')
  expect(render(first)).toContain('href="https://a.cn"')
  expect(render(second)).toContain('==a== :smile: $x$ <a href="https://b.cn">docs</a>')
  second.reset()
  expect(render(second)).toContain('==a== :smile: $x$ [docs][k]')
  expect(render(first)).toContain('href="https://a.cn"')
})

test('增量追加后清空定义会触发重绘，保留各种引用原文', () => {
  const renderer = createMdastRenderer(syntax)
  const blocks = parseBlocks('[one][d] ![pic][d] [d][] [d]\n\n[d]: https://x.com\n')
  const render = () => renderer.renderBlockHtml(blocks[0]!.mdast, blocks[0]!.raw)
  expect(renderer.addLinkDefinitions(blocks)).toBe(true)
  expect(render()).toContain('<img src="https://x.com"')
  expect(renderer.setLinkDefinitions([])).toBe(true)
  expect(render()).toBe('<p>[one][d] ![pic][d] [d][] [d]</p>')
  expect(renderer.setLinkDefinitions([])).toBe(false)
})

test('多根按顺序渲染，未知内容与空根安全回退', () => {
  const { renderBlockHtml } = createMdastRenderer(syntax)
  const heading = { type: 'heading', depth: 9, children: [{ type: 'text', value: 'A&B' }] }
  const roots = [heading, { type: 'unknown', value: '<img>' }]
  expect(renderBlockHtml(roots, '')).toBe('<h6>A&amp;B</h6><div class="preform">&lt;img&gt;</div>')
  expect(renderBlockHtml([], '<raw>')).toBe('<div class="preform unknown">&lt;raw&gt;</div>')
})

test('折叠块标题与正文共用行内标签配对和 Markdown 过滤', () => {
  const raw = '<details open>\n<summary>A <kbd>**K**</kbd></summary>\n\ntext <u>x</u>\n</details>'
  const html = renderMd(raw)
  expect(html).toContain('<details class="html-details" open>')
  expect(html).toContain('<summary>A <kbd class="html-kbd"><strong>K</strong></kbd></summary>')
  expect(html).toContain('<p>text <u class="html-u">x</u></p>')
  expect(renderMd(raw.replace('details open', 'details class="x"'))).not.toContain('<details')
  expect(renderMd('A <kbd><u>x</u> B')).toContain('<code>&lt;kbd&gt;</code><u class="html-u">x</u>')
})
