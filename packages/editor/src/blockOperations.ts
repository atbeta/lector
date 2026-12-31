import type { BlockView } from '@lector/core'
import { createBlockContent } from './blockContent.ts'
import { createBlockStructure } from './blockStructure.ts'
import type { BlockText } from './blockText.ts'
import type { CaretIntent } from './caretNavigation.ts'
import type { DocumentSession } from './documentSession.ts'
import { createOperationHistory, type OperationHistoryHost } from './operationHistory.ts'

interface BlockOperationsDeps extends OperationHistoryHost {
  session: DocumentSession
  text: Pick<BlockText, 'write'>
  blocksMounted?(): boolean
  invalidateBlock?(id: string): void
  focusBlock(id: string, intent?: CaretIntent): void
  forgetBlockViews(removed: readonly BlockView[]): void
  focusAfterStructuralEdit(id: string | null, intent?: CaretIntent): void
  insertImageMarkdownAtCaret(md: string): void
  beforeStructuralEdit?(): void
}

/** 每个编辑器共享一条块操作历史。外部调用方只提交编辑意图，不单独拼装撤销闭包。 */
export function createBlockOperations(deps: BlockOperationsDeps) {
  const { session } = deps
  const blocksMounted = () => !!session.source && (deps.blocksMounted?.() ?? true)
  const { applyBlockEdit, ...history } = createOperationHistory(deps)
  const content = createBlockContent({
    ...deps, applyBlockEdit,
    isLive: block => blocksMounted() && session.blocks.includes(block),
  })
  const structure = createBlockStructure({
    ...deps, blocksMounted, applyBlockEdit, editBlock: content.editBlock,
  })
  return { ...structure, ...content, ...history }
}

export type BlockOperations = ReturnType<typeof createBlockOperations>
