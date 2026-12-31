import { IMAGE_PENDING_SCHEME } from './imageInsert.ts'
import { t } from './i18n.ts'
import { iconSvg } from './icons.ts'
import { expandEmojiShortcodes } from './emojiShortcode.ts'
import { esc, safeHref } from './htmlSafety.ts'
import { looksLikeMath } from './mathPreview.ts'
import { renderInlineHtml, renderMarkdownImage } from './rawHtml.ts'
import type { MarkdownContext, MdastNode as Node } from './mdastTypes.ts'

/** 引用在源码里的尾巴：`[text][label]` / `[text][]` / `[text]`。 */
function referenceSuffix(n: Node): string {
  if (n.referenceType === 'full') return `[${esc(n.label ?? n.identifier ?? '')}]`
  if (n.referenceType === 'collapsed') return '[]'
  return ''
}

export function createInlineRenderer(context: MarkdownContext) {
  function inline(children: Node[] | undefined): string {
    return children ? renderInlineHtml(children, inlineNode, context.settings.markHighlight) : ''
  }

  function inlineNode(n: Node): string {
    switch (n.type) {
      case 'text': {
        // 软换行（段内单个换行）在 mdast 里就是 text 里的 `\n`。这里原样保留进
        // HTML，显示与否交给 CSS 的 white-space（settings → preserveSoftBreaks*，
        // 规则在 reader.css）。这样切偏好不用重渲染，阅读与导出也能各管各的。
        // 硬换行（行尾两空格/反斜杠）是 mdast 的 `break` 节点，下面固定输出 <br />。
        const text = esc(n.value ?? '')
        return context.settings.emojiShortcodes ? expandEmojiShortcodes(text) : text
      }
      case 'emphasis':
        return `<em>${inline(n.children)}</em>`
      case 'strong':
        return `<strong>${inline(n.children)}</strong>`
      case 'delete':
        return `<del>${inline(n.children)}</del>`
      case 'inlineCode':
        return `<code>${esc(n.value ?? '')}</code>`
      case 'link': {
        const href = safeHref(n.url ?? '')
        if (!href) return `<span>${inline(n.children)}</span>`
        return `<a href="${esc(href)}"${n.title ? ` data-tip="${esc(n.title)}"` : ''}>${inline(n.children)}</a>`
      }
      case 'image': {
        const rawUrl = n.url ?? ''
        // 上传中占位（imageController 先落的临时语法）：画成弱化占位框，
        // 占位地址只用来跟踪上传，不是可加载的图片资源。
        if (rawUrl.startsWith(IMAGE_PENDING_SCHEME)) {
          const label = t('imageUploading')
          return `<span class="img-pending" data-tip="${esc(label)}">${iconSvg('image', 15)}<span>${esc(label)}</span></span>`
        }
        return renderMarkdownImage(rawUrl, n.alt ?? '')
      }
      case 'linkReference':
      case 'imageReference': {
        const resolved = context.resolve(n)
        if (resolved) return inlineNode(resolved)
        // 定义被删后，尚未重解析的引用还原为源码。
        const label = n.type === 'imageReference' ? `![${esc(n.alt ?? '')}]` : `[${inline(n.children)}]`
        return label + referenceSuffix(n)
      }
      case 'inlineMath': {
        const tex = n.value ?? ''
        if (!context.settings.math || !looksLikeMath(tex)) return `$${esc(tex)}$`
        const result = context.readMath(tex, false)
        if (result?.failed) return result.html
        return `<span class="math math-inline">${result?.html ?? esc(tex)}</span>`
      }
      case 'footnoteReference':
        // 脚注引用：渲染成上标序号并链接到文末定义。锚点统一用 identifier
        // （mdast 保证它在同一篇内唯一；label 只是源码里的原样代号，可能重复）。
        // id="fnref-…" 供定义侧的跳回链接定位。不带方括号（GitHub 同款），
        // 上标本身已足够与正文区分。
        {
          const id = n.identifier ?? n.label ?? ''
          const shown = n.label ?? n.identifier ?? ''
          return `<sup class="footnote-ref" id="fnref-${esc(id)}"><a href="#fn-${esc(id)}">${esc(shown)}</a></sup>`
        }
      case 'break':
        return '<br />'
      case 'mark':
        // ==高亮==（pandoc mark 扩展）。关掉时原样吐回定界符。
        return context.settings.markHighlight
          ? `<mark class="html-mark">${inline(n.children)}</mark>`
          : `==${inline(n.children)}==`
      default:
        return esc(n.value ?? '')
    }
  }

  return inline
}
