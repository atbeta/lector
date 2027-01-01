import type { BlockView } from '@lector/core'
import type { EditorView } from '@codemirror/view'

/** 点击或方向键跨块后，光标要落到哪里。 */
export type CaretIntent =
  | { mode: 'coords'; x: number; y: number }
  | { mode: 'start'; x?: number }
  | { mode: 'end'; x?: number }
  /** 落到块内某个字符偏移（图片动作「编辑源码」用：把光标放到图片语法上）。 */
  | { mode: 'pos'; pos: number }

export function placeCaret(view: EditorView, intent: CaretIntent) {
  const doc = view.state.doc
  let pos: number | null = null
  if (intent.mode === 'coords') {
    pos = view.posAtCoords({ x: intent.x, y: intent.y })
  } else if (intent.mode === 'pos') {
    pos = Math.max(0, Math.min(doc.length, intent.pos))
  } else if (intent.mode === 'start') {
    if (intent.x == null) pos = 0
    else {
      const line = doc.line(1)
      const c = view.coordsAtPos(line.from)
      pos = c ? view.posAtCoords({ x: intent.x, y: c.top + 1 }) : 0
    }
  } else if (intent.x == null) {
    pos = doc.length
  } else {
    const line = doc.line(doc.lines)
    const c = view.coordsAtPos(line.to)
    pos = c ? view.posAtCoords({ x: intent.x, y: c.top + 1 }) : doc.length
  }
  if (pos == null) pos = intent.mode === 'end' ? doc.length : 0
  view.dispatch({ selection: { anchor: pos }, scrollIntoView: true })
}

export function caretX(view: EditorView): number | undefined {
  return view.coordsAtPos(view.state.selection.main.head)?.left
}

export function atVisualVerticalEdge(view: EditorView, down: boolean): boolean {
  if (view.composing) return false
  const sel = view.state.selection.main
  if (!sel.empty) return false
  const moved = view.moveVertically(sel, down)
  if (moved.head === sel.head) return true
  // 单行块上 moveVertically 常把光标挪到行尾，head 变了但还在同一视觉行
  const a = view.coordsAtPos(sel.head)
  const b = view.coordsAtPos(moved.head)
  if (!a || !b) return true
  return a.top < b.bottom && b.top < a.bottom
}

export function atHorizontalEdge(view: EditorView, right: boolean): boolean {
  if (view.composing) return false
  const sel = view.state.selection.main
  if (!sel.empty) return false
  return right ? sel.head === view.state.doc.length : sel.head === 0
}

export interface BlockNavigation {
  adjacent(direction: -1 | 1): BlockView | undefined
  navigate(target: BlockView, intent: CaretIntent): void
}

/** 一次挂载只保留最后一次定位请求。离开块、输入或主动改选区后，旧请求失效。 */
export function createBlockCaret({ adjacent, navigate }: BlockNavigation) {
  let frame: number | null = null
  let timer: number | null = null

  function cancel(): void {
    if (frame !== null) cancelAnimationFrame(frame)
    if (timer !== null) window.clearTimeout(timer)
    frame = null
    timer = null
  }

  function focus(view: EditorView, intent?: CaretIntent): void {
    cancel()
    if (intent) placeCaret(view, intent)
    view.focus()
  }

  function focusOnMount(view: EditorView, intent?: CaretIntent): void {
    // 只有新挂载的视图需要等布局。段首、段尾和字符偏移必须在下一次按键前就位。
    if (!intent || intent.mode === 'pos' || intent.x == null) return focus(view, intent)
    const { doc, selection } = view.state
    const owner = view.dom.ownerDocument.activeElement
    frame = requestAnimationFrame(() => {
      frame = null
      if (view.state.doc !== doc || view.state.selection !== selection || view.composing) return
      if (!view.hasFocus && view.dom.ownerDocument.activeElement !== owner) return
      focus(view, intent)
    })
  }

  function cross(view: EditorView, direction: -1 | 1, vertical: boolean): boolean {
    const forward = direction === 1
    const atEdge = vertical ? atVisualVerticalEdge : atHorizontalEdge
    if (!atEdge(view, forward)) return false
    const target = adjacent(direction)
    if (!target) return false
    cancel()
    const { doc, selection } = view.state
    const x = vertical ? caretX(view) : undefined
    const mode = forward ? 'start' : 'end'
    // 等 keydown 结束再销毁当前 CM。按键期间可能已改选区、开始组字或插入了相邻块。
    timer = window.setTimeout(() => {
      timer = null
      if (!view.hasFocus || view.composing || view.state.doc !== doc || view.state.selection !== selection) return
      if (adjacent(direction) === target) navigate(target, x == null ? { mode } : { mode, x })
    }, 0)
    return true
  }

  return {
    focus, focusOnMount, cancel,
    keymap: {
      ArrowUp: (view: EditorView) => cross(view, -1, true),
      ArrowDown: (view: EditorView) => cross(view, 1, true),
      ArrowLeft: (view: EditorView) => cross(view, -1, false),
      ArrowRight: (view: EditorView) => cross(view, 1, false),
    },
  }
}
