import {
  definitionsFromBlocks,
  isWhitespaceGap,
  markMdastFresh,
  markMdastStale,
  type BlockView,
} from '@lector/core'
import type { DocumentSession } from './documentSession.ts'
import { mdastForEditedBlock } from './mdastSync.ts'

/** 原文、磁盘差异和预览树一起维护。只在输入期间推迟解析，保存与失焦都要结算。 */
export function createBlockText(session: Pick<DocumentSession, 'blocks' | 'originals'>) {
  // 只记尚未解析的输入。整篇重建可能复用 id，新块对象拥有自己的树。
  const pending = new WeakMap<BlockView, string>()

  function updateRaw(block: BlockView, raw: string): void {
    block.raw = raw
    block.dirty = raw !== session.originals.get(block.id)
  }

  function syncInput(block: BlockView, raw: string): void {
    const parsed = pending.get(block) ?? block.raw
    updateRaw(block, raw)
    if (raw === parsed) {
      pending.delete(block)
      markMdastFresh(block)
    } else {
      pending.set(block, parsed)
      markMdastStale(block)
    }
  }

  /** 清空内容块后仍留一个可编辑段落，原有空白缝保持原样。 */
  function commit(block: BlockView, raw: string, next: ReturnType<typeof mdastForEditedBlock>): void {
    const emptyParagraph = !isWhitespaceGap(block) && !raw.trim()
    updateRaw(block, raw)
    block.kind = emptyParagraph ? 'paragraph' : next.kind
    block.mdast = next.mdast
    pending.delete(block)
    markMdastFresh(block)
  }

  function write(block: BlockView, raw: string): void {
    const defs = raw.includes('[') ? definitionsFromBlocks(session.blocks) : undefined
    commit(block, raw, mdastForEditedBlock(raw, defs))
  }

  /** 同一次替换可能同时改名引用和定义。先收集替换后的定义，再解析引用，最后一次性写回。 */
  function writeBatch(changes: ReadonlyMap<BlockView, string>): void {
    const prepared = new Map<BlockView, ReturnType<typeof mdastForEditedBlock>>()
    let hasReferences = false
    for (const [block, raw] of changes) {
      prepared.set(block, mdastForEditedBlock(raw))
      if (raw.includes('[')) hasReferences = true
    }
    if (hasReferences) {
      const defs = definitionsFromBlocks(session.blocks.map(block => prepared.get(block) ?? block))
      for (const [block, raw] of changes) {
        if (raw.includes('[')) prepared.set(block, mdastForEditedBlock(raw, defs))
      }
    }
    for (const [block, raw] of changes) commit(block, raw, prepared.get(block)!)
  }

  function finalize(block: BlockView): void {
    // 不回读 CM 的 LF 文本。光标路过混合行尾的块时必须保留原始切片。
    if (pending.has(block)) write(block, block.raw)
  }

  return { syncInput, write, writeBatch, finalize }
}

export type BlockText = ReturnType<typeof createBlockText>
