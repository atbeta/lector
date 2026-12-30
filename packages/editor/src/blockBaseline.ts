import { serialize, type BlockView } from '@lector/core'
import type { DocumentSession, DocumentVersion, SaveSnapshot } from './documentSession.ts'
import { sessionIsDirty } from './sessionDirty.ts'

type BlockState = Pick<DocumentSession, 'blocks' | 'originals' | 'structuralDirty' | 'source'>

export function captureBlockSave({ blocks }: BlockState, version: DocumentVersion): SaveSnapshot {
  return { ...version, text: serialize(blocks), originals: new Map(blocks.map(b => [b.id, b.raw])) }
}

/** 块表结构变化后，原来的 id 和切片边界可能都已失效。先比长度，再逐片比对，避免逐键拼整篇。 */
function matchesText(blocks: readonly BlockView[], text: string): boolean {
  let length = 0
  for (const block of blocks) length += block.raw.length
  if (length !== text.length) return false
  let offset = 0
  for (const block of blocks) {
    if (!text.startsWith(block.raw, offset)) return false
    offset += block.raw.length
  }
  return true
}

/** 已对齐的块沿用已知原文。其余块暂以当前切片为准，由结构标记记录整篇差异。 */
export function setBlockBaseline(
  session: BlockState,
  { originals, structuralDirty = false }: { originals?: ReadonlyMap<string, string>; structuralDirty?: boolean } = {},
): void {
  const next = new Map<string, string>()
  for (const block of session.blocks) {
    const original = originals?.get(block.id) ?? block.raw
    next.set(block.id, original)
    block.dirty = block.raw !== original
  }
  session.originals = next
  session.structuralDirty = structuralDirty
}

/** 回执只移动基线。写盘期间若切过档、重排过块，旧 id 不足以证明新旧块表对齐。 */
export function rebaseBlocks(session: BlockState, snapshot: SaveSnapshot): void {
  const originals = snapshot.originals
  if (originals && originals.size === session.blocks.length) {
    const ids = originals.keys()
    if (session.blocks.every(b => ids.next().value === b.id)) {
      setBlockBaseline(session, { originals })
      return
    }
  }
  // 源码档的块表可能还停留在挂载前。即使修订号相同，也要核对实际写出的正文。
  setBlockBaseline(session, { structuralDirty: !matchesText(session.blocks, snapshot.text) })
}

/** 撤销结构操作或把整篇改回磁盘原文时，按当前分块重新建立干净基线。 */
export function refreshBlockDirty(session: BlockState): boolean {
  if (session.structuralDirty && session.source && matchesText(session.blocks, session.source.text)) {
    setBlockBaseline(session)
  }
  return sessionIsDirty(session.blocks, session.structuralDirty)
}
