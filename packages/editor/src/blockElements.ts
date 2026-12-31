import { isWhitespaceGap, type BlockView } from '@lector/core'
import type { ViewMode } from './viewMode.ts'
import { iconSvg } from './icons.ts'
import { t } from './i18n.ts'
import { decorateCodeBlock, teardownCodePreview } from './codePreview.ts'
import { headingDepth } from './outlineModel.ts'
import { applyKeyedChildren } from './reconcile.ts'

interface ElementHost {
  contentEl: HTMLElement
  getViewMode(): ViewMode
  mountFocused(el: HTMLElement, host: HTMLElement, block: BlockView): void
  renderBlockHtml(mdast: unknown, raw: string): string
  release(id: string, el: HTMLElement): void
  invalidateLayout(): void
}

function applyBlockMeta(el: HTMLElement, block: BlockView) {
  el.dataset.kind = block.kind
  // 把块 id 写进 DOM：大纲行、测试、排障都要能自证「这一行指的是哪个块」。
  // 曾经出现过大纲行指着已被替换的旧 id 的情况（表现为高亮消失、点击无反应），
  // 没有这个属性就只能靠猜。
  el.dataset.blockId = block.id
  const depth = headingDepth(block)
  if (depth != null) el.dataset.depth = String(depth)
  else delete el.dataset.depth
}

function createBlockEl(block: BlockView): HTMLElement {
  const el = document.createElement('div')
  el.className = 'block'
  applyBlockMeta(el, block)
  if (isWhitespaceGap(block)) el.classList.add('gap')
  return el
}

// 缓存失效不代表旧节点已拆掉。切回屏外占位前也必须解绑图表并清掉聚焦外观。
export function prepareBlockShell(el: HTMLElement, block: BlockView): void {
  if (el.hasChildNodes()) {
    teardownCodePreview(el)
    el.replaceChildren()
  }
  el.className = 'block'
  applyBlockMeta(el, block)
}

/**
 * 块的边界指示器（完整理由见 chrome.css 的「块指示器」段）。两个节点都挂，
 * 由样式按 `html[data-mode]` 决定哪一个上场——**每档只出一样东西**：
 *   - 轨道：只读档。那里没有衬底、没有左边线、也没有把手，边界只有它说。
 *   - 把手：编辑档。把右键那份块菜单显性化（此前只能靠右键猜出来）。
 * 用样式而不是渲染时判断，切档才不用重渲染整篇块。
 *
 * 每轮渲染重建，不维护第二份「把手表」：重画会 replaceChildren，
 * 那种平行 Map 迟早和 blocksEl 走岔（换文件、块被删时要各清一次，漏一处就是幽灵节点）。
 */
function appendBlockChrome(el: HTMLElement, block: BlockView): void {
  // 段间空白缝（.gap）零高、pointer-events:none：没有表面，也没有「一块」可言
  if (isWhitespaceGap(block) || block.kind === 'pending') return

  const rail = document.createElement('div')
  rail.className = 'block-rail'
  rail.setAttribute('aria-hidden', 'true')
  el.appendChild(rail)

  // 把手只在「点得开菜单」的块上长出来：unknown 是解析不出内容的降级块（见 core/parse.ts
  // 的尾部残余兜底），它没有块菜单。有把手却点了没反应，比没有把手更糟——
  // 把手出现本身就该是「这里有菜单」的承诺。
  if (block.kind === 'unknown') return

  const handle = document.createElement('button')
  handle.type = 'button'
  handle.className = 'block-handle'
  // 不进 Tab 序：一篇文档几百个块，逐个 Tab 过去等于键盘不可用。
  // 块菜单本身还有右键和（将来的）快捷键这两条路。
  handle.tabIndex = -1
  handle.setAttribute('aria-label', t('blockActions'))
  handle.innerHTML = iconSvg('grip', 16)
  el.appendChild(handle)
}

/** 块元素按 id 复用。暂离块档只摘下，删除和换文档则释放元素持有的资源。 */
export function createBlockElements(host: ElementHost) {
  const { contentEl, mountFocused, getViewMode } = host
  const blocksEl = new Map<string, HTMLElement>()

  function elementFor(block: BlockView): HTMLElement {
    let el = blocksEl.get(block.id)
    if (!el) {
      el = createBlockEl(block)
      blocksEl.set(block.id, el)
      host.invalidateLayout()
    }
    return el
  }

  function forget(id: string) {
    const el = blocksEl.get(id)
    if (!el) return
    host.release(id, el)
    teardownCodePreview(el)
    el.remove()
    blocksEl.delete(id)
    host.invalidateLayout()
  }

  function prepare(blocks: BlockView[], deferred: boolean): HTMLElement[] {
    const desired = blocks.map(elementFor)
    const seen = new Set(blocks.map(block => block.id))
    for (const id of blocksEl.keys()) {
      if (!seen.has(id)) forget(id)
    }
    if (!deferred) {
      applyKeyedChildren(contentEl, desired)
    } else if (contentEl.childElementCount) {
      // 屏外调度只会追加尾部。若已挂载区域中间插入了新块，要先补齐这一段，
      // 否则中间的块会被追加到文末，按 offsetTop 二分也会命中错误的元素。
      let end = 0
      let changed = false
      for (const [i, el] of desired.entries()) {
        if (el.parentNode !== contentEl) continue
        end = i + 1
        if (el.previousElementSibling !== (desired[i - 1] ?? null)) changed = true
      }
      if (changed) applyKeyedChildren(contentEl, desired.slice(0, end))
    }
    return desired
  }

  function append(blocks: BlockView[], fresh: BlockView[], end: number) {
    // 文末定义可能替换文首的引用块，仅此时需要按整张表重新对齐。
    const start = end - fresh.length
    if (!fresh.every((block, i) => block === blocks[start + i])) {
      applyKeyedChildren(contentEl, blocks.map(elementFor))
      return
    }
    const pending = blocksEl.get('pending')
    const anchor = pending?.parentNode === contentEl ? pending : null
    for (const block of fresh) contentEl.insertBefore(elementFor(block), anchor)
  }

  function paint(el: HTMLElement, block: BlockView, focus: boolean) {
    teardownCodePreview(el)
    applyBlockMeta(el, block)
    el.replaceChildren()
    if (block.kind === 'pending' || isWhitespaceGap(block)) {
      // 不把未解析的尾巴画成源码：那可能是好几 MB 的文本。
      el.className = block.kind === 'pending' ? 'block' : 'block gap'
      return
    }
    el.classList.remove('gap')
    el.classList.toggle('focused', focus)
    if (focus) {
      const editorEl = document.createElement('div')
      editorEl.className = 'cm-host'
      applyBlockMeta(editorEl, block)
      el.appendChild(editorEl)
      mountFocused(el, editorEl, block)
    } else {
      const preview = document.createElement('div')
      preview.className = 'preview reading-prose'
      preview.innerHTML = host.renderBlockHtml(block.mdast, block.raw)
      el.appendChild(preview)
      if (block.kind === 'code') decorateCodeBlock(preview, getViewMode)
    }
    appendBlockChrome(el, block)
  }

  function detach() {
    for (const el of blocksEl.values()) el.remove()
  }

  function reset() {
    // 块表可能已经被替换，以实际持有的元素为准。
    for (const el of blocksEl.values()) {
      if (el.dataset.kind === 'code') teardownCodePreview(el)
      el.remove()
    }
    blocksEl.clear()
  }

  return { prepare, append, paint, forget, detach, reset, get: (id: string) => blocksEl.get(id) }
}
