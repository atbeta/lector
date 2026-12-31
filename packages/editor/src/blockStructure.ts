import { isFocusableBlock, isWhitespaceGap, parseOne, type BlockKind, type BlockView } from '@lector/core'
import type { EditorView } from '@codemirror/view'
import type { BlockText } from './blockText.ts'
import type { CaretIntent } from './caretNavigation.ts'
import type { DocumentSession } from './documentSession.ts'
import type { ApplyBlockEdit } from './operationHistory.ts'
import { t } from './i18n.ts'

interface StructureDeps {
  session: DocumentSession
  text: Pick<BlockText, 'write'>
  blocksMounted(): boolean
  beforeStructuralEdit?(): void
  applyBlockEdit: ApplyBlockEdit
  editBlock(block: BlockView, before: string, raw: string, label: string): boolean
  focusBlock(id: string): void
  forgetBlockViews(removed: readonly BlockView[]): void
  focusAfterStructuralEdit(id: string | null, intent?: CaretIntent): void
  insertImageMarkdownAtCaret(md: string): void
  markDirty(): void
  render(): Promise<void>
}

/**
 * 引用 / 列表想再写一行，第一次回车仍留在块里。
 * 末尾已经是空行，或最后一行只剩引用符 / 列表记号时，再按回车是离开这块，
 * 到后面新开一段。代码块里的空行是内容，不走这里。
 */
function exitContainerRaw(kind: BlockKind, doc: string): string | null {
  if (kind !== 'blockquote' && kind !== 'list') return null
  const nl = doc.lastIndexOf('\n')
  if (nl < 0) return null
  const last = doc.slice(nl + 1)
  const blankLine = last === ''
  const emptyQuote = kind === 'blockquote' && /^>{1,}\s*$/.test(last)
  const emptyItem = kind === 'list' && /^(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s*)?$/.test(last)
  if (!blankLine && !emptyQuote && !emptyItem) return null
  const kept = doc.slice(0, nl)
  if (kept.trim() === '') return null
  return kept
}

/** 结构操作只持有当前块表的对象。缝和内容块一起进出，原有切片不重新序列化。 */
export function createBlockStructure({
  session, text, blocksMounted, beforeStructuralEdit, applyBlockEdit, editBlock,
  forgetBlockViews, focusBlock, focusAfterStructuralEdit, insertImageMarkdownAtCaret, markDirty, render,
}: StructureDeps) {
  let seq = 0

  function make(kind: 'paragraph' | 'code' | 'unknown', at: number, raw: string): BlockView {
    return {
      id: 'e' + ++seq, kind, start: at, end: at, raw, dirty: true,
      mdast: kind === 'unknown' ? null : parseOne(raw),
    }
  }

  function prepare(): boolean {
    if (!blocksMounted()) return false
    const { sessionId } = session
    beforeStructuralEdit?.()
    // 排空尾部解析可能替换块对象，甚至通过同步通知重开同一路径。
    return sessionId === session.sessionId && blocksMounted()
  }

  function insert(at: number, items: BlockView[]): void {
    session.blocks.splice(at, 0, ...items)
    for (const block of items) session.originals.set(block.id, block.raw)
    session.structuralDirty = true
  }

  /** 同一段块可摘除、插回。重放时校验对象身份，避免按旧下标误删相邻块。 */
  function range(at: number, items: BlockView[]) {
    const previous = session.blocks[at - 1]
    function restore(): boolean {
      const i = previous ? session.blocks.indexOf(previous) + 1 : 0
      if ((previous && !i) || session.blocks.includes(items[0]!)) return false
      insert(i, items)
      return true
    }
    function remove(): boolean {
      const i = session.blocks.indexOf(items[0]!)
      if (i < 0 || !items.every((block, n) => session.blocks[i + n] === block)) return false
      session.blocks.splice(i, items.length)
      session.structuralDirty = true
      for (const block of items) session.originals.delete(block.id)
      forgetBlockViews(items)
      return true
    }
    return { restore, remove }
  }

  function insertNear(id: string, side: 'before' | 'after', kind: 'paragraph' | 'code'): void {
    if (!prepare()) return
    const i = session.blocks.findIndex(b => b.id === id)
    const anchor = session.blocks[i]
    if (!anchor || !isFocusableBlock(anchor)) return
    const before = side === 'before'
    const at = before ? anchor.start : anchor.end
    const raw = kind === 'code' ? t('mermaidTemplate') : ''
    const block = make(kind, at, raw)
    const gap = make('unknown', at, '\n\n')
    // 原文切片不带行尾，新增的缝必须位于锚点和新段落之间。
    const pair = before ? range(i, [block, gap]) : range(i + 1, [gap, block])
    applyBlockEdit({
      label: t('menuUndoInsert'),
      redo() {
        if (!pair.restore()) return false
        focusAfterStructuralEdit(block.id)
        return true
      },
      undo: () => block.raw === raw && pair.remove(),
    })
  }

  function deleteBlock(id: string): void {
    if (!prepare()) return
    const i = session.blocks.findIndex(b => b.id === id)
    const block = session.blocks[i]
    if (!block || !isFocusableBlock(block)) return
    if (!session.blocks.some(b => b !== block && isFocusableBlock(b))) {
      // 保留唯一可编辑段落，原有空白缝和行尾不动。
      const cleared = editBlock(block, block.raw, '', t('menuUndoBlock'))
      if (cleared && blocksMounted() && session.blocks.includes(block)) focusBlock(id)
      return
    }
    const after = isWhitespaceGap(session.blocks[i + 1])
    const from = !after && isWhitespaceGap(session.blocks[i - 1]) ? i - 1 : i
    const removed = range(from, session.blocks.slice(from, i + (after ? 2 : 1)))
    applyBlockEdit({ label: t('menuUndoBlock'), undo: removed.restore, redo: removed.remove })
  }

  /** 聚焦段末回车 → 在后面开一段空段落。段落和标题在块末直接离开；引用和列表要先多出一行空行。 */
  function splitBlock(block: BlockView, view: EditorView): boolean {
    // IME 组合期间的 Enter 是确认候选，不是拆块（同 caretNavigation 的 composition 守卫）
    if (view.composing) return false
    const doc = view.state.doc.toString()
    const pos = view.state.selection.main.head
    if (pos !== doc.length || !view.state.selection.main.empty) return false
    const exiting = exitContainerRaw(block.kind, doc)
    if (block.kind !== 'paragraph' && block.kind !== 'heading' && exiting === null) return false
    // ``` 回车要展开成代码块。那条绑定优先级更低，这里让开。
    const lineStart = doc.lastIndexOf('\n', Math.max(0, pos - 1)) + 1
    if (/^\s*```\s*$/.test(doc.slice(lineStart))) return false
    if (!prepare()) return false
    const i = session.blocks.indexOf(block)
    const gap = session.blocks[i + 1]
    if (i < 0 || !gap || !isWhitespaceGap(gap)) return false
    const empty = make('paragraph', gap.start, '')
    const extra = make('unknown', gap.start, gap.raw || '\n\n')
    const added = range(i + 2, [empty, extra])
    const before = block.raw
    return applyBlockEdit({
      label: t('menuUndoInsert'),
      redo() {
        if (block.raw !== before || !added.restore()) return false
        if (exiting !== null) text.write(block, exiting)
        focusAfterStructuralEdit(empty.id)
        return true
      },
      undo() {
        if (empty.raw || (exiting !== null && block.raw !== exiting) || !added.remove()) return false
        if (exiting !== null) text.write(block, before)
        focusAfterStructuralEdit(block.id, { mode: 'end' })
        return true
      },
    })
  }

  function mergeBlock(block: BlockView, view: EditorView): boolean {
    const { main } = view.state.selection
    if (view.composing || !main.empty || main.head !== 0 || view.state.doc.toString().trim()) return false
    if (!prepare()) return false
    const i = session.blocks.indexOf(block)
    if (i < 0 || block.raw.trim() || !isFocusableBlock(block)) return false
    // unknown 也可能是真实正文。只能吃掉空白缝，且必须有可聚焦的相邻段落。
    let from = i
    while (isWhitespaceGap(session.blocks[from - 1])) from--
    const previous = session.blocks[from - 1]
    let end = i + 1
    if (!previous) {
      while (isWhitespaceGap(session.blocks[end])) end++
    }
    const target = previous ?? session.blocks[end]
    if (!target || !isFocusableBlock(target)) return false
    const removed = range(from, session.blocks.slice(from, end))
    return applyBlockEdit({
      label: t('menuUndoBlock'),
      redo() {
        if (block.raw.trim() || !removed.remove()) return false
        focusAfterStructuralEdit(target.id, { mode: previous ? 'end' : 'start' })
        return true
      },
      undo() {
        if (!removed.restore()) return false
        focusAfterStructuralEdit(block.id, { mode: 'start' })
        return true
      },
    })
  }

  /** 图片占位还会异步换成实际地址，不能把临时地址当成可重放的原文。 */
  function insertImage(at: number, md: string): string {
    const previous = session.blocks[at - 1]
    const offset = previous?.end ?? 0
    const items: BlockView[] = []
    if (previous && !isWhitespaceGap(previous)) items.push(make('unknown', offset, '\n\n'))
    const image = make('paragraph', offset, md)
    items.push(image)
    insert(at, items)
    markDirty()
    void render()
    return image.id
  }

  function appendImageParagraph(md: string): void {
    if (!prepare()) return
    const first = session.blocks[0]
    if (session.blocks.length === 1 && first && isFocusableBlock(first) && first.raw === '') {
      text.write(first, md)
      markDirty()
      void render()
    } else insertImage(session.blocks.length, md)
  }

  function insertAfterBlock(id: string, md: string): string | void {
    if (!blocksMounted()) return insertImageMarkdownAtCaret(md)
    if (!prepare()) return
    const i = session.blocks.findIndex(b => b.id === id)
    if (i < 0) return insertImageMarkdownAtCaret(md)
    return insertImage(i + 1, md)
  }

  return {
    insertParagraphBefore: (id: string) => insertNear(id, 'before', 'paragraph'),
    insertParagraphAfter: (id: string) => insertNear(id, 'after', 'paragraph'),
    insertMermaidAfter: (id: string) => insertNear(id, 'after', 'code'),
    deleteBlock, splitBlock, mergeBlock, appendImageParagraph, insertAfterBlock,
  }
}
