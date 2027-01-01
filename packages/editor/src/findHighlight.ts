/**
 * 查找命中高亮：把正文里匹配到的文字包成 `<mark class="find-hit">`，当前命中再加深一层。
 *
 * 为什么直接改 DOM、而不进渲染管线：
 *   - 查找结果是**临时的**，不属于文档模型——写进块数据会污染 dirty 判定，
 *     用户只是搜了一下，状态行就变成「未保存」，甚至可能被写回磁盘；
 *   - 重建整篇又会让长文档在输入框里每敲一个字就整页重排。
 * 所以这里只做「临时标记」，关掉查找时原样拆掉（unwrap + normalize），
 * 文档数据一个字节都不动。
 *
 * 三个容易踩的点：
 *   1. 只处理文本节点，且跳过编辑器（块内源码）、脚本、以及已经标过的命中——
 *      对已包裹的节点再包一层会越包越深；
 *   2. 大小写不敏感，但保留原文大小写（mark 里放原文）；
 *   3. 拆/装都要成对：clear 用 replaceChild + normalize 把文本合回去。
 */

import type { FindHost } from './documentSurface.ts'
import type { CompiledFind } from './findMatch.ts'
import { blockOccurrence } from './findNavigation.ts'
import type { FindResults } from './findResults.ts'

const HIT = 'find-hit'
const CURRENT = 'find-hit--current'

/** 收集可安全标记的文本节点 */
function textNodes(root: HTMLElement): Text[] {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const parent = node.parentElement
      if (!parent) return NodeFilter.FILTER_REJECT
      // 跳过的都是「不是文档正文」的文本：
      //   .cm-editor  块内源码（另有自己的高亮）
      //   script/style 不是内容
      //   mark.find-hit 已标过的，再包一层会越包越深
      //   .mermaid-svg 图里的文字是 SVG 生成的，不是正文
      //   .ln-gutter   代码块的行号列——**装饰**，文本内容是 "1\n2\n3..."。
      //                漏掉它的后果很具体：搜 "1" 会把行号也点亮，于是
      //                「计数 6 处 / 高亮 10 个」对不上，而计数才是对的。
      if (parent.closest('.cm-editor, script, style, mark.find-hit, .mermaid-svg, .ln-gutter')) {
        return NodeFilter.FILTER_REJECT
      }
      return node.nodeValue && node.nodeValue.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT
    },
  })
  const out: Text[] = []
  let n: Node | null
  while ((n = walker.nextNode())) out.push(n as Text)
  return out
}

/** 拆掉所有命中标记，文本复原（查找关闭、查询清空、文档重绘前都要调） */
export function clearFindHighlight(root: HTMLElement): void {
  const parents = new Set<Node>()
  for (const mark of root.querySelectorAll(`mark.${HIT}`)) {
    const parent = mark.parentNode
    if (!parent) continue
    parent.replaceChild(document.createTextNode(mark.textContent ?? ''), mark)
    parents.add(parent)
  }
  for (const parent of parents) parent.normalize()
}

function markMatches(root: HTMLElement, c: CompiledFind) {
  if (!c.ok) return
  for (const node of textNodes(root)) {
    const text = node.nodeValue ?? ''
    const found = c.find(text)
    if (found.length === 0) continue
    const frag = document.createDocumentFragment()
    let cursor = 0
    for (const h of found) {
      if (h.start > cursor) frag.appendChild(document.createTextNode(text.slice(cursor, h.start)))
      const mark = document.createElement('mark')
      mark.className = HIT
      mark.textContent = text.slice(h.start, h.end)
      frag.appendChild(mark)
      cursor = h.end
    }
    frag.appendChild(document.createTextNode(text.slice(cursor)))
    node.parentNode?.replaceChild(frag, node)
  }
}

/** 主动导航只滚一次。后台重算和屏外块补绘只同步标记，保留阅读位置。 */
export function createFindHighlights(root: HTMLElement, host: FindHost) {
  let painted: FindResults | null = null
  let target: ReturnType<typeof blockOccurrence> = null
  let current: Element | null = null

  function markCurrent(block: HTMLElement) {
    if (!target || block.dataset.blockId !== target.id) return
    current = block.querySelectorAll(`mark.${HIT}`)[target.nth] ?? null
    current?.classList.add(CURRENT)
  }

  function paintBlock(block: HTMLElement) {
    if (!painted?.blocks.has(block.dataset.blockId!)) return
    markMatches(block, painted.pattern)
    markCurrent(block)
  }

  function reveal(scrollTo: (id: string) => void) {
    // 链接地址等源码命中可能没有对应的可见文本，退回到块定位。
    if (current) current.scrollIntoView({ block: 'center', behavior: 'auto' })
    else if (target) scrollTo(target.id)
  }

  function sync(results: FindResults, cursor: number, scroll: boolean) {
    if (host.kind === 'source') {
      if (results.total) host.reveal(results.hits, cursor, scroll)
      else host.clear()
      return
    }
    current?.classList.remove(CURRENT)
    current = null
    target = blockOccurrence(results, cursor)
    if (painted !== results) {
      clearFindHighlight(root)
      painted = results
      if (target) root.querySelectorAll<HTMLElement>('.block[data-block-id]').forEach(paintBlock)
    } else if (target) {
      const block = root.querySelector<HTMLElement>(`.block[data-block-id="${CSS.escape(target.id)}"]`)
      if (block) markCurrent(block)
    }
    if (scroll) reveal(host.scrollTo)
  }

  function clear() {
    if (host.kind === 'source') host.clear()
    else clearFindHighlight(root)
    painted = target = current = null
  }

  return { sync, paintBlock, clear }
}
