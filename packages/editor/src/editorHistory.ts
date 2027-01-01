import { undo as cmUndo, redo as cmRedo, undoDepth, redoDepth } from '@codemirror/commands'
import type { EditorState } from '@codemirror/state'
import type { BlockView } from '@lector/core'
import type { DocumentSurface } from './documentSurface.ts'
import type { BlockOperations } from './blockOperations.ts'
import { detachHistory, reusableHistory } from './cmHistory.ts'

type Direction = 'undo' | 'redo'

interface HistoryHost {
  surface(): Pick<DocumentSurface, 'kind' | 'saveText' | 'restoreWhole' | 'undoHistory' | 'redoHistory'>
  operations: Pick<BlockOperations,
    | 'undoBlockOp' | 'undoModeSwitch' | 'redoFallback' | 'pushModeSwitchUndo'
    | 'clearUndo' | 'discardBlockOps' | 'setBlockRaw'
  >
  findBlock(id: string): BlockView | undefined
  reveal(id: string): void
  onEmpty(direction: Direction): void
}

/** 每个编辑器一份。已挂载的 CM 自己维护历史，失焦后才把状态交到这里。 */
export function createEditorHistory({ surface, operations, findBlock, reveal, onEmpty }: HistoryHost) {
  const saved = new Map<string, EditorState>()
  let lastEditedId: string | null = null
  let modeStart: string | null = null

  function forget(id: string): void {
    saved.delete(id)
    if (id === lastEditedId) lastEditedId = null
  }

  /** 只交接正文、选区和历史，避免失焦块长期持有旧挂载的扩展和回调。 */
  function remember(id: string, state: EditorState): void {
    const detached = detachHistory(state)
    if (detached) saved.set(id, detached)
    else forget(id)
  }

  function take(block: BlockView): EditorState | undefined {
    const state = reusableHistory(saved.get(block.id), block.raw)
    // 挂载期间不保留第二份可操作的历史。原文被替换时也不能再回放旧状态。
    if (state) saved.delete(block.id)
    else forget(block.id)
    return state
  }

  /** 只有继承身份的块能接回输入历史，结构操作持有旧对象，不能跨表回放。 */
  function retainBlocks(ids: ReadonlySet<string>): void {
    for (const id of saved.keys()) if (!ids.has(id)) forget(id)
    operations.discardBlockOps()
  }

  /** 不搬动焦点，直接在刚编辑过的块的 EditorState 上执行命令。 */
  function stepDetached(direction: Direction): boolean {
    const id = lastEditedId
    if (!id || !saved.has(id) || surface().kind !== 'blocks') return false
    const block = findBlock(id)
    const state = block && reusableHistory(saved.get(id), block.raw)
    if (!block || !state) {
      forget(id)
      return false
    }
    const depth = direction === 'undo' ? undoDepth : redoDepth
    if (depth(state) === 0) return false
    const step = direction === 'undo' ? cmUndo : cmRedo
    let next = state
    if (!step({ state, dispatch: tr => { next = tr.state } })) return false
    saved.set(id, next)
    operations.setBlockRaw(block, next.doc.toString())
    reveal(id)
    return true
  }

  function empty(direction: Direction): false {
    onEmpty(direction)
    return false
  }

  // 块表重建时会丢弃旧结构操作，因此仍有效的结构操作总比切档快照新。
  function undoFallback(): boolean {
    return operations.undoBlockOp() || operations.undoModeSwitch() || stepDetached('undo') || empty('undo')
  }

  function redoFallback(): boolean {
    return operations.redoFallback() || stepDetached('redo') || empty('redo')
  }

  function undo(): boolean {
    return surface().undoHistory() || undoFallback()
  }

  // 兜底操作最后被撤掉，优先重放。所有来源都为空时才提示一次。
  function redo(): boolean {
    return operations.redoFallback() || surface().redoHistory() || stepDetached('redo') || empty('redo')
  }

  function beginMode(text: string): void {
    modeStart = text
  }

  /** 旧承载卸载前取存盘正文。交接成功才推进基线，挂载失败不能吞掉结构撤销。 */
  function captureMode() {
    const previous = surface()
    const fromBlocks = previous.kind === 'blocks'
    const text = previous.saveText()
    return {
      text,
      commit() {
        if (modeStart !== null && modeStart !== text) operations.pushModeSwitchUndo(modeStart)
        modeStart = text
        if (fromBlocks) operations.discardBlockOps()
      },
    }
  }

  /** 回放是新的切档基线。先更新再写正文，避免同步通知中切档把撤销当新编辑、清空重做。 */
  function restoreMode(text: string): void {
    const current = surface()
    if (current.kind === 'large') return
    const before = modeStart
    modeStart = text
    if (!current.restoreWhole(text)) modeStart = before
  }

  function reset(): void {
    saved.clear()
    lastEditedId = null
    modeStart = null
    operations.clearUndo()
  }

  return {
    remember, take, forget, retainBlocks, reset,
    edited(id: string) { lastEditedId = id },
    beginMode, captureMode, restoreMode,
    undo, redo, undoFallback, redoFallback,
  }
}

export type EditorHistory = ReturnType<typeof createEditorHistory>
