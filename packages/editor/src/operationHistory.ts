import { t } from './i18n.ts'
import { modShift } from './keys.ts'
import { createUndoStack, type UndoEntry } from './undoStack.ts'

export interface OperationHistoryHost {
  markDirty(): void
  render(): Promise<void>
  onUndo(label: string): void
  wholeText(): string
  replaceWholeDocument?: (raw: string) => void
}

/** 操作只改块表和焦点。目标已失效时返回 false，不发变更通知。 */
export type BlockEdit = Required<UndoEntry<boolean>>
export type ApplyBlockEdit = (edit: BlockEdit) => boolean

const UNDO_LIMIT = 20
const MODE_SNAPSHOT_MAX_CHARS = 1_000_000

/** 块操作和切档快照分别撤销，按实际撤销顺序共用一条重做链。 */
export function createOperationHistory({
  markDirty, render, onUndo, wholeText, replaceWholeDocument,
}: OperationHistoryHost) {
  const blocks = createUndoStack<boolean>(UNDO_LIMIT)
  const modes = createUndoStack<boolean>(UNDO_LIMIT)
  const redo: Array<{ source: 'block' | 'mode'; entry: BlockEdit }> = []
  let baseline: string | null = null
  let generation = 0

  function invalidateRedo(): void {
    generation++
    redo.length = 0
    baseline = null
  }

  function publish(): boolean {
    // 订阅者可能同步撤销或重做，仅由最后一次操作绘制并显示回执。
    const ticket = ++generation
    markDirty()
    if (ticket === generation) void render()
    return ticket === generation
  }

  /** 先记账再通知。订阅者可能立即撤销，或同步打开另一份文档并清空历史。 */
  function applyBlockEdit(edit: BlockEdit): boolean {
    const ticket = generation
    if (!edit.redo() || ticket !== generation) return false
    invalidateRedo()
    blocks.push(edit.label, edit.undo, edit.redo)
    publish()
    return true
  }

  function pushModeSwitchUndo(before: string): void {
    if (!replaceWholeDocument) return
    invalidateRedo()
    // 超限时也丢弃更早的快照，避免下一次撤销跨过未记录的正文。
    if (before.length > MODE_SNAPSHOT_MAX_CHARS) {
      modes.clear()
      return
    }
    let after = ''
    modes.push(
      t('menuUndoModeSwitch', { redoKey: modShift('Z') }),
      () => {
        after = wholeText()
        replaceWholeDocument(before)
        return true
      },
      () => {
        replaceWholeDocument(after)
        return true
      },
    )
  }

  function undo(source: 'block' | 'mode'): boolean {
    const ticket = generation
    const entry = (source === 'block' ? blocks : modes).undo()
    if (!entry) return false
    // 整篇替换会同步触发正文通知，期间可能已经换文档或开始新的编辑。
    if (ticket !== generation) return true
    if (entry.redo) {
      redo.push({ source, entry: { label: entry.label, undo: entry.undo, redo: entry.redo } })
      baseline = wholeText()
    } else invalidateRedo()
    if (source === 'mode' || publish()) onUndo(entry.label)
    return true
  }

  function redoFallback(): boolean {
    const item = redo.pop()
    if (!item) return false
    // CM 内的输入不进块级栈，重放前仍要检查整篇正文是否与撤销后相同。
    if (wholeText() !== baseline) {
      invalidateRedo()
      return false
    }
    const ticket = generation
    const { source, entry } = item
    if (!entry.redo()) {
      invalidateRedo()
      return false
    }
    if (ticket !== generation) return true
    const stack = source === 'block' ? blocks : modes
    stack.push(entry.label, entry.undo, entry.redo)
    baseline = redo.length ? wholeText() : null
    if (source === 'block') publish()
    return true
  }

  function clearUndo(): void {
    blocks.clear()
    modes.clear()
    invalidateRedo()
  }

  /** 整篇重建也可能发生在切档快照回放中，只丢弃依赖旧块对象的记录。 */
  function discardBlockOps(): void {
    blocks.clear()
    for (let i = redo.length - 1; i >= 0; i--) {
      if (redo[i]!.source === 'block') redo.splice(i, 1)
    }
    if (!redo.length) baseline = null
  }

  return {
    applyBlockEdit, pushModeSwitchUndo, clearUndo, discardBlockOps, redoFallback,
    undoBlockOp: () => undo('block'),
    undoModeSwitch: () => undo('mode'),
  }
}
