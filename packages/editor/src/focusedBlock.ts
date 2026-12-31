import { adjacentFocusableId, isFocusableBlock, type BlockView } from '@lector/core'
import type { EditorView } from '@codemirror/view'
import { undo, redo, undoDepth, redoDepth } from '@codemirror/commands'
import { mountEditor, type CmHandle } from './cm.ts'
import type { DocumentSession } from './documentSession.ts'
import type { BlockOperations } from './blockOperations.ts'
import type { createBlockRenderer } from './blockRenderer.ts'
import type { EditorHistory } from './editorHistory.ts'
import { mermaidLanguage } from './mermaidLanguage.ts'
import { createMermaidLivePanel, type MermaidLivePanel } from './mermaidLive.ts'
import { getSettings } from './settings.ts'
import { showSvgInLightbox } from './lightbox.ts'
import { closeSelectionBubble, openSelectionBubble } from './selectionBubble.ts'
import { type CaretIntent, placeCaret, caretX, atVisualVerticalEdge, atHorizontalEdge } from './caretNavigation.ts'

interface FocusHost {
  session: Pick<DocumentSession, 'blocks' | 'focusedId'>
  renderer: Pick<ReturnType<typeof createBlockRenderer>,
    'getElement' | 'findBlock' | 'paintBlock' | 'remember' | 'invalidateBlock' | 'forget'>
  operations: Pick<BlockOperations, 'splitBlock' | 'mergeBlock'>
  history: Pick<EditorHistory, 'edited' | 'remember' | 'take' | 'forget' | 'undoFallback' | 'redoFallback'>
  blocksMounted(): boolean
  syncBlockText(block: BlockView, text: string): void
  finalizeBlock(block: BlockView, refresh: boolean): void
  render(): Promise<void>
}

/** focusedId 是下一次绘制的目标。已挂载的 CM 必须始终跟自己的块一起保存和释放。 */
export function createFocusedBlock({
  session, renderer, operations, history, blocksMounted, syncBlockText, finalizeBlock, render,
}: FocusHost) {
  let active: { block: BlockView; cm: CmHandle } | null = null
  let caretIntent: CaretIntent | null = null
  let caretFrame: number | null = null
  let mermaidPanel: MermaidLivePanel | null = null

  function cancelCaret(): void {
    if (caretFrame !== null) cancelAnimationFrame(caretFrame)
    caretFrame = null
  }

  function unmount(keepHistory: boolean): void {
    cancelCaret()
    caretIntent = null
    if (!active) return
    const { block, cm } = active
    active = null
    if (keepHistory) history.remember(block.id, cm.view.state)
    else history.forget(block.id)
    // 同一帧 A → B → A 时，上一轮延迟预览还没画，缓存不能再声称 A 的 CM 仍在。
    renderer.invalidateBlock(block.id)
    closeSelectionBubble()
    mermaidPanel?.destroy()
    mermaidPanel = null
    cm.destroy()
  }

  function release(keepHistory: boolean): void {
    unmount(keepHistory)
    session.focusedId = null
  }

  /** 方向键顶到块边界 → 跳到相邻可聚焦块，并接上光标列。 */
  function moveAcrossBlocks(
    block: BlockView,
    view: EditorView,
    dir: 'up' | 'down' | 'left' | 'right',
  ): boolean {
    const vertical = dir === 'up' || dir === 'down'
    const forward = dir === 'down' || dir === 'right'
    if (vertical ? !atVisualVerticalEdge(view, forward) : !atHorizontalEdge(view, forward)) {
      return false
    }
    const nextId = adjacentFocusableId(session.blocks, block.id, forward ? 1 : -1)
    if (!nextId) return false
    const x = vertical ? caretX(view) : undefined
    const intent: CaretIntent = forward
      ? x == null ? { mode: 'start' } : { mode: 'start', x }
      : x == null ? { mode: 'end' } : { mode: 'end', x }
    // 等当前 keydown 结束再切块。换文档可能复用相同的块 id，不能让旧按键抢走焦点。
    window.setTimeout(() => {
      if (active?.cm.view !== view || !blocksMounted()) return
      if (session.focusedId !== block.id || renderer.findBlock(block.id) !== block) return
      focusBlock(nextId, intent)
      renderer.getElement(nextId)?.scrollIntoView({ block: 'nearest' })
    }, 0)
    return true
  }

  /** mermaid 围栏块：聚焦时挂实时预览、换专用语法高亮。 */
  function isMermaidBlock(block: BlockView): boolean {
    return block.kind === 'code' && /^\s*```\s*mermaid\b/.test(block.raw)
  }

  function mountFocused(el: HTMLElement, host: HTMLElement, block: BlockView): void {
    const intent = caretIntent
    unmount(true)
    const state = history.take(block)
    // mermaid 块：源码下方挂实时预览，语法高亮换专用分词器
    const mermaid = isMermaidBlock(block)
    const config = {
      autoCharacterPairs: getSettings().autoCharacterPairs,
      showWhitespace: getSettings().showWhitespace,
      // 行号只给代码块：段落块挂 gutter 没有意义
      lineNumbers: block.kind === 'code' && getSettings().codeLineNumbers,
      // 块内历史见底后，⌘Z 接着撤块级操作（见 cmKeymap.ts 的 Mod-z）
      onUndoFallback: history.undoFallback,
      // 块内重做历史见底后，⌘⇧Z / Ctrl+Y 接着放块级 / 切档的重做（见 cmKeymap.ts）
      onRedoFallback: history.redoFallback,
      // 代码块里不做 HTML→Markdown：那里要的是代码原文
      pasteHtmlAsMarkdown: block.kind !== 'code',
      structuralKeymap: {
        Enter: (view: EditorView) => operations.splitBlock(block, view),
        Backspace: (view: EditorView) => operations.mergeBlock(block, view),
        ArrowUp: (view: EditorView) => moveAcrossBlocks(block, view, 'up'),
        ArrowDown: (view: EditorView) => moveAcrossBlocks(block, view, 'down'),
        ArrowLeft: (view: EditorView) => moveAcrossBlocks(block, view, 'left'),
        ArrowRight: (view: EditorView) => moveAcrossBlocks(block, view, 'right'),
      },
    }
    const cm = mountEditor(
      host,
      block.raw,
      (text) => {
        if (active?.block !== block) return
        cancelCaret()
        history.edited(block.id)
        syncBlockText(block, text)
        mermaidPanel?.update(text)
      },
      {
        ...config,
        // mermaid 块换专用语法高亮（围栏 + 图类型 + 箭头 + 注释）
        ...(mermaid ? { language: mermaidLanguage } : {}),
        ...(state ? { initialState: state } : {}),
        // 选中文字 → 浮出格式浮条；空选区/失焦 → 收起。
        // 位置由 CM 自己算（coordsAtPos），浮条只负责摆和点。
        onSelectionChange: (sel) => {
          if (!sel || active?.block !== block) {
            closeSelectionBubble()
            return
          }
          openSelectionBubble(sel, active.cm.view)
        },
      },
    )
    active = { block, cm }
    if (mermaid) {
      mermaidPanel = createMermaidLivePanel(block.raw, (svg) => showSvgInLightbox(svg, 'mermaid'))
      el.appendChild(mermaidPanel.el)
    }
    const place = () => {
      caretFrame = null
      if (active?.cm !== cm) return
      cm.view.focus()
      if (intent) placeCaret(cm.view, intent)
    }
    // 字符偏移和不带横坐标的段首、段尾立即生效，紧接着的方向键才能读到正确选区。
    // 鼠标点击和上下跨块需要等布局完成，才能用 posAtCoords 定位。
    if (!intent || intent.mode === 'pos' || intent.x == null) place()
    else caretFrame = requestAnimationFrame(place)
  }

  function finalizeFocused(): void {
    closeSelectionBubble()
    if (active) finalizeBlock(active.block, true)
  }

  function focusBlock(id: string, intent?: CaretIntent) {
    if (!blocksMounted()) return
    if (session.focusedId === id) {
      const cm = active?.cm
      if (intent) {
        cancelCaret()
        if (cm) {
          placeCaret(cm.view, intent)
          cm.view.focus()
        } else {
          caretIntent = intent
        }
      }
      return
    }
    const next = session.blocks.find((b) => b.id === id)
    if (!next || !isFocusableBlock(next)) return
    const prevId = session.focusedId
    finalizeFocused()
    unmount(true)
    session.focusedId = id
    caretIntent = intent ?? null
    // 先挂这块的 CM：编辑档还原上一块预览（图 / mermaid）若插在前面，
    // 源码档只是填一段文本，观感就是「源码点一下就进、编辑要顿一下」。
    renderer.paintBlock(next)
    caretIntent = null
    if (prevId && prevId !== id) {
      const prev = session.blocks.find((b) => b.id === prevId)
      if (prev) {
        requestAnimationFrame(() => {
          if (session.focusedId === prev.id || renderer.findBlock(prev.id) !== prev) return
          renderer.paintBlock(prev)
        })
      }
    }
  }

  function defocus() {
    const prevId = session.focusedId
    finalizeFocused()
    unmount(true)
    session.focusedId = null
    if (prevId) {
      const prev = session.blocks.find((b) => b.id === prevId)
      if (prev) renderer.paintBlock(prev)
      return
    }
    void render()
  }

  /** 外部替换正文后丢弃旧历史，保留聚焦目标供重画时重新挂载。 */
  function invalidate(id: string): void {
    if (active?.block.id === id) unmount(false)
    history.forget(id)
  }

  function forgetBlockViews(removed: readonly BlockView[]): void {
    for (const block of removed) {
      if (block.id === session.focusedId) release(false)
      renderer.forget(block.id)
      history.forget(block.id)
    }
  }

  function focusAfterStructuralEdit(id: string | null, intent?: CaretIntent): void {
    // 结构操作先交接焦点，记录历史后再统一通知和绘制，不发布中间状态。
    if (active) finalizeBlock(active.block, false)
    unmount(true)
    session.focusedId = id
    caretIntent = intent ?? null
  }

  /** 保存时只更新绘制缓存，保留光标、选区和输入法组合。 */
  function preserveOnSave(): void {
    if (active) renderer.remember(active.block)
  }

  return {
    mountFocused, focusBlock, defocus, finalizeFocused, focusAfterStructuralEdit,
    forgetBlockViews, preserveOnSave, invalidate, release,
    refreshDiagram: () => mermaidPanel?.refresh(),
    getView: () => active?.cm.view ?? null,
    undoHistory: () => !!active && undoDepth(active.cm.view.state) > 0 && undo(active.cm.view),
    redoHistory: () => !!active && redoDepth(active.cm.view.state) > 0 && redo(active.cm.view),
  }
}
