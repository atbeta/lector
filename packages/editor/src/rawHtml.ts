import { decodeEntities } from '@lector/core'
import { resolveImageSrc } from './asset.ts'
import { esc } from './htmlSafety.ts'
import type { MdastNode as Node } from './mdastTypes.ts'

/** 行内 HTML 白名单：无属性开闭标签，micromark 会拆成三个节点再在这里配对。 */
const INLINE_HTML_TAGS = 'kbd|sub|sup|u|mark'
const INLINE_HTML_OPEN = new RegExp(`^<(${INLINE_HTML_TAGS})>$`, 'i')
const INLINE_HTML_CLOSE = new RegExp(`^<\\/(${INLINE_HTML_TAGS})>$`, 'i')

/** HTML `<img>` 只认这四个属性；其余（on* / style / srcset…）整段降级。 */
const HTML_IMG_ATTRS = new Set(['src', 'alt', 'width', 'height'])

/**
 * 图片标签的公共档位。
 *
 * loading/decoding 不是可选优化，是正文图片的默认档：
 *  - decoding="async" 让解码离开主线程。一篇带十几张图的笔记，光解码就能把
 *    滚动和输入卡出可感知的顿挫，而正文是阅读器的主角。
 *  - loading="lazy" 把取图排到视口临近时。视口内的图浏览器仍会立刻取，
 *    所以首屏不受影响；真正的收益在长文档往下滚的那一路——那些图本来
 *    就用不上，却已经在首屏抢过一轮带宽与主线程。
 * 冷启动 1.5s 与「正文先出现」都写进了成功标准，这两条是其中最便宜的一环。
 *
 * 两条发射路径（Markdown `![]()` 与白名单 HTML `<img>`）必须共用这一份：
 * 曾经只改了 HTML 那条，于是占绝大多数的 `![](a.png)` 一直还在急加载。
 */
function imgTag(src: string, alt: string, extra = ''): string {
  const tail = extra ? ` ${extra.trim()}` : ''
  return `<img src="${esc(src)}" alt="${esc(alt)}" loading="lazy" decoding="async"${tail} />`
}

export function renderMarkdownImage(url: string, alt: string): string {
  return imgTag(resolveImageSrc(url), alt)
}

/**
 * 白名单 HTML `<img>`：只认 src/alt/数字宽高，src 走 resolveImageSrc。
 * 带 on* / style / srcset 等未知属性、危险协议、解析失败 → null（调用方转义降级）。
 * 渲出的节点带 data-html-img，图片菜单据此不把它算进 listImages 下标。
 */
export function renderHtmlImg(value: string): string | null {
  const raw = value.trim()
  const wrapped = /^<p>\s*(<img\b[\s\S]*?\/?>)\s*<\/p>$/i.exec(raw)
  const tag = (wrapped?.[1] ?? raw).trim()
  const m = /^<img(\s[\s\S]*?)?\/?>$/i.exec(tag)
  if (!m) return null
  const attrs = parseHtmlAttrs(m[1] ?? '')
  if (!attrs) return null
  const srcRaw = (attrs.src ?? '').trim()
  if (!srcRaw) return null
  // 原生 HTML 不允许指定壳的内部资源协议。
  if (/^[a-z][a-z0-9+.-]*:/i.test(srcRaw) && !/^(https?:|data:)/i.test(srcRaw)) return null
  const src = resolveImageSrc(srcRaw)
  if (!src) return null
  const alt = attrs.alt ?? ''
  const width = parseImgDimension(attrs.width)
  const height = parseImgDimension(attrs.height)
  if (attrs.width != null && width == null) return null
  if (attrs.height != null && height == null) return null
  const dim = `${width != null ? ` width="${width}"` : ''}${height != null ? ` height="${height}"` : ''}`
  return imgTag(src, alt, `${dim} data-html-img="1"`)
}

/** 只认纯数字或数字+px；拒 100% / auto / 表达式。 */
function parseImgDimension(raw: string | undefined): string | null {
  if (raw == null) return null
  const m = /^(\d+)(?:px)?$/i.exec(raw.trim())
  if (!m) return null
  const n = Number(m[1])
  if (!Number.isInteger(n) || n <= 0 || n > 10000) return null
  return String(n)
}

/**
 * 极小属性解析：名=值，值可双引/单引/无引号。布尔属性、重复名、解析失败一律 null。
 * 不做通用 HTML 解析——只够 lone <img> 的白名单属性。
 */
function parseHtmlAttrs(s: string): Record<string, string> | null {
  const out: Record<string, string> = {}
  let i = 0
  while (i < s.length) {
    while (i < s.length && /\s/.test(s[i]!)) i++
    if (i >= s.length) break
    if (!/[A-Za-z_]/.test(s[i]!)) return null
    const start = i
    i++
    while (i < s.length && /[\w:-]/.test(s[i]!)) i++
    const name = s.slice(start, i).toLowerCase()
    if (!HTML_IMG_ATTRS.has(name) || Object.hasOwn(out, name)) return null
    while (i < s.length && /\s/.test(s[i]!)) i++
    if (s[i] !== '=') return null
    i++
    while (i < s.length && /\s/.test(s[i]!)) i++
    let value = ''
    const q = s[i]
    if (q === '"' || q === "'") {
      i++
      const end = s.indexOf(q, i)
      if (end < 0) return null
      value = s.slice(i, end)
      i = end + 1
      if (i < s.length && !/\s/.test(s[i]!)) return null
    } else {
      const vStart = i
      while (i < s.length && !/[\s"'`=<>]/.test(s[i]!)) i++
      if (i === vStart) return null
      value = s.slice(vStart, i)
    }
    out[name] = decodeEntities(value)
  }
  return out
}

// 开标签先按源码输出，只有栈顶配对成功才替换占位。避免嵌套时反复拼接整段内容。
export function renderInlineHtml(children: Node[], renderNode: (node: Node) => string, markHighlight: boolean): string {
  const out: string[] = []
  const pending: { tag: string; index: number }[] = []
  for (const child of children) {
    if (child.type !== 'html') {
      out.push(renderNode(child))
      continue
    }
    const raw = child.value ?? ''
    const open = INLINE_HTML_OPEN.exec(raw)
    const close = INLINE_HTML_CLOSE.exec(raw)
    if (open) {
      pending.push({ tag: open[1]!.toLowerCase(), index: out.length })
    } else if (close) {
      const tag = close[1]!.toLowerCase()
      const top = pending.at(-1)
      if (top?.tag === tag) {
        pending.pop()
        const literal = tag === 'mark' && !markHighlight
        out[top.index] = literal ? '&lt;mark&gt;' : `<${tag} class="html-${tag}">`
        out.push(literal ? '&lt;/mark&gt;' : `</${tag}>`)
        continue
      }
    } else if (/^<br\s*\/?>$/i.test(raw)) {
      out.push('<br />')
      continue
    } else {
      const img = renderHtmlImg(raw)
      if (img) {
        out.push(img)
        continue
      }
    }
    out.push(`<code>${esc(raw)}</code>`)
  }
  return out.join('')
}

/** 只识别裸 details 和 open。返回的内容仍是源码，必须再按 Markdown 渲染。 */
export function parseDetails(value: string) {
  const m = value.match(/^\s*<details(\s+open)?\s*>\n?([\s\S]*?)\n?<\/details>\s*$/i)
  if (!m) return null
  const sm = (m[2] ?? '').match(/^\s*<summary>([\s\S]*?)<\/summary>\s*\n?([\s\S]*)$/i)
  return { open: !!m[1], summary: sm?.[1], body: sm?.[2] ?? m[2] ?? '' }
}
