import { parseBlockRoots } from '@lector/core'
import { renderFrontmatter } from './frontmatterHtml.ts'
import { esc } from './htmlSafety.ts'
import { parseDetails, renderHtmlImg } from './rawHtml.ts'
import { createInlineRenderer } from './markdownInline.ts'
import type { MarkdownContext, MdastNode as Node } from './mdastTypes.ts'
import { highlightCode } from './highlight.ts'
import { t } from './i18n.ts'
import { iconSvg } from './icons.ts'

/**
 * 纯数字单元格：可带正负号、千分位、小数，可带常见单位/后缀。
 * 长度设上限，是为了别把 "2026-09-14 的会议记录" 这种也判成数字。
 */
const NUMERIC_CELL =
  /^[~≈±]?\s*[-+]?\d[\d,]*(?:\.\d+)?\s*(?:%|ms|s|min|hours?|h|px|em|rem|kb|mb|gb|tb|k|m|b|次|个|条|张|行|字|天|小时|分钟|秒)?$/i

/** 是否该右对齐（数字列）。导出是为了能被单测直接盯住。 */
export function isNumericCell(text: string): boolean {
  return text.length > 0 && text.length <= 24 && NUMERIC_CELL.test(text)
}

const ALERT_META = {
  note: { icon: 'info', label: () => t('alertNote') },
  tip: { icon: 'alertTip', label: () => t('alertTip') },
  important: { icon: 'alertImportant', label: () => t('alertImportant') },
  warning: { icon: 'alertWarning', label: () => t('alertWarning') },
  caution: { icon: 'alertCaution', label: () => t('alertCaution') },
} as const
type AlertKind = keyof typeof ALERT_META
const ALERT_MARKER = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\][ \t]*(?:\r?\n|$)/i

export function createMarkdownBlocks(context: MarkdownContext) {
  const inline = createInlineRenderer(context)

  function renderDetailsBlock(value: string): string | null {
    const details = parseDetails(value)
    if (!details) return null
    const { open, summary, body } = details
    const heading = summary == null ? '' : `<summary>${renderInlineMarkdown(summary)}</summary>`
    const bodyHtml = (parseBlockRoots(body) as Node[]).map(blockToHtml).join('')
    return `<details class="html-details"${open ? ' open' : ''}>${heading}${bodyHtml}</details>`
  }

  /** summary 等短文本按行内 markdown 渲染（粗体/代码等），失败退回转义原文。 */
  function renderInlineMarkdown(text: string): string {
    const roots = parseBlockRoots(text) as Node[]
    const p = roots.find((r) => r.type === 'paragraph')
    if (!p) return esc(text.trim())
    return inline(p.children)
  }

  function listItems(list: Node): string {
    const items = (list.children ?? []).map((item: Node) => {
      const task = item.checked !== undefined && item.checked !== null
      // 预览里点一下直接切换勾选（点击由 documentClick.ts 拦下
      // 并改写源码，原生 toggle 被 preventDefault）。tabindex=-1：它是预览的一部分，
      // 不该进 Tab 序。checked 只反映初始渲染，真实状态永远以源码为准。
      const checkbox = task
        ? `<input type="checkbox" tabindex="-1"${item.checked ? ' checked' : ''} /> `
        : ''
      // listItem 的 children 通常是 paragraph 或嵌套 list
      const body = (item.children ?? []).map((c) => blockToHtml(c)).join('')
      // 任务项正文包一层 .task-label：已完成态给它加删除线即可，不必把整行压暗
      // （压暗会读成「禁用」，而未完成反而最亮，层级就反了）。
      // 这里必须是 div 不能是 span：body 里是 <p>，把块级塞进行内元素属于非法嵌套，
      // 浏览器会把 span 就地闭合，删除线就落在空元素上。
      return task ? `<li class="task">${checkbox}<div class="task-label">${body}</div></li>` : `<li>${body}</li>`
    })
    return items.join('\n')
  }

  /**
   * 渲染引用块；若首段首行独占一个 GFM Alert 标记（`> [!NOTE]` 等五类），
   * 渲染为带语义图标与色条的提示块。纯呈现层识别，不改动源码字节。
   */
  function renderBlockquote(n: Node): string {
    const children = n.children ?? []
    const first = children[0]
    if (first?.type === 'paragraph' && first.children && first.children.length > 0) {
      const head = first.children[0]
      if (head?.type === 'text' && typeof head.value === 'string') {
        const m = head.value.match(ALERT_MARKER)
        if (m) {
          const restHead = head.value.slice(m[0].length)
          const tailInlines = first.children.slice(1)
          const endedWithNewline = /\n$/.test(m[0])
          const hasSameLineTail = !endedWithNewline && tailInlines.length > 0 && tailInlines[0]?.type !== 'break'
          if (!hasSameLineTail) {
            const kind = m[1]!.toLowerCase() as AlertKind
            const meta = ALERT_META[kind]
            const nextFirstChildren: Node[] = []
            if (restHead) nextFirstChildren.push({ ...head, value: restHead })
            const startIdx = !endedWithNewline && tailInlines[0]?.type === 'break' ? 1 : 0
            nextFirstChildren.push(...tailInlines.slice(startIdx))
            const bodyNodes: Node[] =
              nextFirstChildren.length > 0
                ? [{ ...first, children: nextFirstChildren }, ...children.slice(1)]
                : children.slice(1)
            const bodyHtml = bodyNodes.map((c) => blockToHtml(c)).join('')
            return `<blockquote class="callout callout-${kind}" data-callout="${kind}"><p class="callout-title">${iconSvg(meta.icon, 15)}<span>${esc(meta.label())}</span></p>${bodyHtml}</blockquote>`
          }
        }
      }
    }
    return `<blockquote>${children.map((c) => blockToHtml(c)).join('')}</blockquote>`
  }

  function blockToHtml(n: Node): string {
    switch (n.type) {
      case 'paragraph':
        return `<p>${inline(n.children)}</p>`
      case 'heading': {
        const h = Math.min(6, Math.max(1, n.depth ?? 1))
        return `<h${h}>${inline(n.children)}</h${h}>`
      }
      case 'list': {
        const tag = n.ordered ? 'ol' : 'ul'
        return `<${tag}>${listItems(n)}</${tag}>`
      }
      case 'blockquote':
        return renderBlockquote(n)
      case 'code': {
        // 高亮只改显示，不改源码：token 由 highlightCode 转义后包 span。
        // 行号 gutter：多行块才挂（单行标行号没有意义）；显隐由根类
        // code-ln-off 控制（设置面板实时切换，无需重渲染）。
        const lang = n.lang ?? ''
        const value = n.value ?? ''
        const lineCount = value.split('\n').length
        const gutter =
          lineCount > 1
            ? `<span class="ln-gutter" aria-hidden="true">${Array.from({ length: lineCount }, (_, i) => i + 1).join('\n')}</span>`
            : ''
        return `<pre${gutter ? ' class="has-ln"' : ''}>${gutter}<code class="language-${esc(lang)}">${highlightCode(value, lang)}</code></pre>`
      }
      case 'thematicBreak':
        return '<hr />'
      case 'math': {
        // 关掉「内联公式」：块级公式同样原样显示 `$$…$$`。
        if (!context.settings.math) return `<div class="math math-block math-raw">$$${esc(n.value ?? '')}$$</div>`
        const tex = n.value ?? ''
        const html = context.readMath(tex, true)?.html ?? esc(tex)
        return `<div class="math math-block">${html}</div>`
      }
      case 'table': {
        const rows = n.children ?? []
        const head = rows[0]
        const bodyRows = rows.slice(1)
        const columnIsNumeric = (column: number) => {
          const values = bodyRows
            .map((row: Node) => row.children?.[column])
            .filter((cell): cell is Node => Boolean(cell))
            .map((cell: Node) => inline(cell.children).replace(/<[^>]+>/g, '').trim())
            .filter(Boolean)
          return values.length > 0 && values.every(isNumericCell)
        }
        // GFM 的对齐语法（:--- 左 / :---: 中 / ---: 右）由 mdast 记在 table.align。
        // **显式标注优先**；没写冒号的列才回退到「数字列右对齐」这条排版约定。
        const aligns = n.align ?? []
        const alignFor = (column: number, numeric: boolean): string | null => {
          const a = aligns[column]
          if (a === 'left' || a === 'center' || a === 'right') return a
          return numeric ? 'right' : null
        }
        const attr = (a: string | null) => (a ? ` data-align="${a}"` : '')
        const thead = head
          ? `<thead><tr>${(head.children ?? [])
              .map(
                (c: Node, column: number) =>
                  `<th${attr(alignFor(column, columnIsNumeric(column)))}>${inline(c.children)}</th>`,
              )
              .join('')}</tr></thead>`
          : ''
        const tbody = bodyRows
          .map(
            (r: Node) =>
              `<tr>${(r.children ?? [])
                .map((c: Node, column: number) => {
                  // 没标对齐时按这一格的内容兜底：数字右对齐（见 alignFor）。
                  const html = inline(c.children)
                  const plain = html.replace(/<[^>]+>/g, '').trim()
                  return `<td${attr(alignFor(column, isNumericCell(plain)))}>${html}</td>`
                })
                .join('')}</tr>`,
          )
          .join('')
        return `<div class="table-wrap"><table>${thead}<tbody>${tbody}</tbody></table></div>`
      }
      case 'yaml':
        return renderFrontmatter(n.value ?? '')
      case 'footnoteDefinition': {
        // 脚注定义：标号 + 内容 + ↩ 跳回，一行流（GitHub 同款）。内容里的段落
        // 直接渲染行内内容不包 <p>——否则块级 <p> 会把 ↩ 挤到下一行，grid
        // 自动布局还会把它排到第二行第一列（0.27.2 截图里的丑态）。
        const fid = esc(n.identifier ?? n.label ?? '')
        const body = (n.children ?? [])
          .map((c) => (c.type === 'paragraph' ? inline(c.children) : blockToHtml(c)))
          .join('')
        return `<div class="footnote-definition" id="fn-${fid}"><span class="footnote-definition-anchor">${esc(n.label ?? n.identifier ?? '')}</span><div class="footnote-definition-body">${body}<a class="footnote-backref" href="#fnref-${fid}" aria-label="${esc(t('footnoteBack'))}">${iconSvg('backref', 12)}</a></div></div>`
      }
      case 'html': {
        // 只接受整块都是无属性换行的情况，混入其他 HTML 仍走下面的白名单。
        const value = n.value ?? ''
        if (/^\s*(?:<br\s*\/?>\s*)+$/i.test(value)) return '<br />'.repeat(value.match(/<br/gi)!.length)
        const img = renderHtmlImg(n.value ?? '')
        if (img) return img
        const details = renderDetailsBlock(n.value ?? '')
        return details ?? `<pre class="preform">${esc(n.value ?? '')}</pre>`
      }
      default:
        // 未知块：等宽源码
        return `<div class="preform">${esc(n.value ?? '')}</div>`
    }
  }

  function renderOne(mdast: unknown, rawFallback: string): string {
    const n = mdast as Node | null | undefined
    if (!n || typeof n.type !== 'string') {
      return `<div class="preform unknown">${esc(rawFallback)}</div>`
    }
    return blockToHtml(n)
  }

  /** 渲染一块（或脏块产生的多个根）为 HTML。 */
  function renderBlockHtml(mdast: unknown, rawFallback: string): string {
    if (Array.isArray(mdast)) {
      if (mdast.length === 0) return renderOne(null, rawFallback)
      return mdast.map((n) => renderOne(n, rawFallback)).join('')
    }
    return renderOne(mdast, rawFallback)
  }

  return renderBlockHtml
}
