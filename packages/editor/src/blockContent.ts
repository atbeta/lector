import type { BlockView } from '@lector/core'
import type { BlockText } from './blockText.ts'
import type { ApplyBlockEdit } from './operationHistory.ts'
import { openTableEditor, type TablePosition } from './tableEditor.ts'
import { t } from './i18n.ts'

interface ContentDeps {
  text: Pick<BlockText, 'write'>
  isLive(block: BlockView): boolean
  applyBlockEdit: ApplyBlockEdit
  markDirty(): void
  invalidateBlock?(id: string): void
  focusBlock(id: string): void
}

/** 失焦块的 CM 历史回放只同步原文。菜单、表格和任务操作另记一次可撤销的修改。 */
export function createBlockContent({
  text, isLive, applyBlockEdit, markDirty, invalidateBlock, focusBlock,
}: ContentDeps) {
  function setBlockRaw(block: BlockView, raw: string): void {
    if (block.raw === raw || !isLive(block)) return
    text.write(block, raw)
    markDirty()
  }

  function editBlock(block: BlockView, before: string, raw: string, label: string): boolean {
    if (raw === before) return isLive(block) && block.raw === before
    function write(expected: string, next: string): boolean {
      // 后续输入或换表后，即使 id 相同也不能拿旧整块原文覆盖当前正文。
      if (!isLive(block) || block.raw !== expected) return false
      invalidateBlock?.(block.id)
      text.write(block, next)
      return true
    }
    return applyBlockEdit({ label, undo: () => write(raw, before), redo: () => write(before, raw) })
  }

  function toggleTaskItem(block: BlockView, itemIndex: number, checked: boolean): void {
    // 相同文字的任务按出现次序区分。只改方括号内的一个字符，保留原行尾。
    const lines = block.raw.split('\n')
    let seen = 0
    for (const [i, line] of lines.entries()) {
      const match = line.match(/^(\s*(?:[-*+]|\d+[.)])\s+\[)([ xX])\]/)
      if (!match || seen++ !== itemIndex) continue
      if ((match[2] !== ' ') === checked) return
      const pos = match[1]!.length
      lines[i] = line.slice(0, pos) + (checked ? 'x' : ' ') + line.slice(pos + 1)
      editBlock(block, block.raw, lines.join('\n'), t('menuUndoCheck'))
      return
    }
  }

  function openTableForBlock(block: BlockView, initialCell?: TablePosition, current: () => boolean = () => true): void {
    if (!isLive(block)) return
    const source = block.raw
    function apply(md: string): boolean {
      return current() && editBlock(block, source, md, t('menuUndoTable'))
    }
    openTableEditor({
      source,
      initialCell,
      onDone: apply,
      onEditSource(md) {
        if (apply(md) && isLive(block)) focusBlock(block.id)
      },
    })
  }

  return { setBlockRaw, editBlock, toggleTaskItem, openTableForBlock }
}
