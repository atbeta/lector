import { tablePositionAt, type TablePosition } from './tableEditor.ts'
import type { BlockView } from '@lector/core'
import type { DocumentSession } from './documentSession.ts'
import { resolveMenuDecision } from './menuTarget.ts'

type Blocks = readonly BlockView[]
type Task = { block: BlockView; index: number; checked: boolean }

export type DocumentMenuTarget =
  | { kind: 'titlebar' }
  | { kind: 'editor'; element: HTMLElement }
  | { kind: 'field'; element: HTMLElement; selected: boolean; writable: boolean }
  | { kind: 'image'; element: HTMLImageElement }
  | { kind: 'link'; href: string; preview: HTMLElement | null }
  | ({ kind: 'task' } & Task)
  | { kind: 'block'; block: BlockView; preview: Element | null; selection: string; cell?: TablePosition | undefined }
  | { kind: 'blankArea'; block: BlockView | null; selection: string }
  | { kind: 'copySelection'; selection: string }
  | { kind: 'none' }

function blockAt(el: Element | null, blocks: Blocks) {
  const id = el?.getAttribute('data-block-id')
  const block = id ? blocks.find(b => b.id === id) : undefined
  return block && block.kind !== 'unknown' && block.kind !== 'pending' ? block : null
}

/** 左键和右键都使用渲染时的勾选态。派发 click 前浏览器已经翻转了 checked。 */
export function taskAt(target: Element, blocks: Blocks): Task | null {
  const li = target.closest('li.task')
  const el = li?.closest('.block')
  if (!li || !el) return null
  const block = blockAt(el, blocks)
  const box = li.querySelector<HTMLInputElement>('input[type=checkbox]')
  if (!block || !box) return null
  const index = Array.from(el.querySelectorAll('li.task')).indexOf(li)
  return index < 0 ? null : { block, index, checked: box.defaultChecked }
}

function selectedText(content: HTMLElement): string {
  const selection = window.getSelection()
  if (!selection || !content.contains(selection.anchorNode) || !content.contains(selection.focusNode)) return ''
  return selection.toString()
}

export function blockMenuTarget(el: HTMLElement, content: HTMLElement, blocks: Blocks, cell?: TablePosition) {
  if (!content.contains(el)) return null
  const block = blockAt(el, blocks)
  if (!block) return null
  return { kind: 'block' as const, block, cell, preview: el.querySelector('.preview'), selection: selectedText(content) }
}

/** 点击正文列自身时从最后一个子节点开始；点击空白缝时从它的前一个兄弟开始。 */
function nearestBefore(target: Element, content: HTMLElement, blocks: Blocks): BlockView | null {
  let node: Element | null = target.closest('.block') ?? target
  while (node && node !== content && node.parentElement !== content) node = node.parentElement
  let prev = node === content ? content.lastElementChild : node?.previousElementSibling
  while (prev) {
    const block = blockAt(prev, blocks)
    if (block) return block
    prev = prev.previousElementSibling
  }
  return null
}

export function textBox(el: HTMLElement): el is HTMLInputElement | HTMLTextAreaElement {
  return el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement
}

export function fieldWritable(el: HTMLElement): boolean {
  return textBox(el) ? !el.disabled && !el.readOnly : el.isContentEditable
}

/** 只在当前编辑器的容器内定位正文，优先级交给 menuTarget 的判定表。 */
export function documentMenuTarget(
  target: Element, content: HTMLElement, { source, blocks }: Pick<DocumentSession, 'source' | 'blocks'>,
): DocumentMenuTarget {
  const inContent = content.contains(target)
  const editor = inContent && target.closest<HTMLElement>('.cm-content')
  const field = target.closest<HTMLElement>('input, textarea, [contenteditable="true"]')
  const link = target.closest('a')
  const el = inContent && target.closest<HTMLElement>('.block')
  const task = inContent && taskAt(target, blocks)
  const selection = window.getSelection()
  const decision = resolveMenuDecision({
    inTitlebarTitle: !!target.closest('.titlebar-title'),
    inEditor: !!editor,
    // 任务复选框不接受剪切或粘贴，应该与同一行的任务文字共用菜单。
    inField: !!field && !field.matches('input[type=checkbox], input[type=radio]'),
    inContent, hasSource: !!source, inProse: !!target.closest('.reading-prose'),
    isImage: target instanceof HTMLImageElement,
    linkHref: link ? link.getAttribute('href') ?? '' : null,
    inTask: !!task, inBlock: !!el, hasSelection: !!selection?.toString(),
  })

  switch (decision.kind) {
    case 'editor':
      if (editor) return { kind: 'editor', element: editor }
      break
    case 'field':
      if (field) {
        const selected = textBox(field)
          ? field.selectionStart !== null && field.selectionStart !== field.selectionEnd
          : !!selectedText(field)
        return { kind: 'field', element: field, selected, writable: fieldWritable(field) }
      }
      break
    case 'image':
      if (target instanceof HTMLImageElement) return { kind: 'image', element: target }
      break
    case 'link':
      return { ...decision, preview: target.closest<HTMLElement>('.preview') }
    case 'task':
      if (task) return { kind: 'task', ...task }
      break
    case 'block':
    case 'blankArea':
      return (el && blockMenuTarget(el, content, blocks, tablePositionAt(target))) ||
        { kind: 'blankArea', block: nearestBefore(target, content, blocks), selection: selectedText(content) }
    case 'copySelection':
      return { ...decision, selection: selection?.toString() ?? '' }
    default:
      return decision
  }
  return { kind: 'none' }
}
