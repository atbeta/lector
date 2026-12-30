import { isWhitespaceGap, parseBlocks, type BlockView } from '@lector/core'
import { setBlockBaseline } from './blockBaseline.ts'
import type { DocumentSession } from './documentSession.ts'

/** 只含空白的文件也要有可聚焦的段落。零长度段落不改动原有空白或行尾。 */
function ensureEditable(blocks: BlockView[]): void {
  if (blocks.every(isWhitespaceGap)) blocks.unshift(...parseBlocks(''))
}

/** 首屏可包含渐进解析的占位块。返回空文档首次绘制后需要聚焦的块。 */
export function openBlockTable(session: DocumentSession, blocks: BlockView[]): string | null {
  ensureEditable(blocks)
  session.blocks = blocks
  setBlockBaseline(session)
  return blocks.every(b => b.kind !== 'pending' && !b.raw.trim()) ? blocks[0]!.id : null
}

/**
 * 旧 id 编码的是编辑前的位置。只让原文相同且不重叠的首尾块继承身份，
 * 中段即使解析出了相同的偏移也不能接回旧历史。返回可复用缓存的 id 集合。
 */
export function rebuildBlockTable(session: DocumentSession, text: string): ReadonlySet<string> {
  const old = session.blocks
  const next = parseBlocks(text)
  ensureEditable(next)
  const kept = new Set<string>()

  function inherit(block: BlockView, previous: BlockView): boolean {
    if (block.raw !== previous.raw || block.kind !== previous.kind) return false
    block.id = previous.id
    kept.add(block.id)
    return true
  }

  const limit = Math.min(old.length, next.length)
  let head = 0
  while (head < limit && inherit(next[head]!, old[head]!)) head++
  let tail = 0
  while (tail < limit - head && inherit(next[next.length - 1 - tail]!, old[old.length - 1 - tail]!)) tail++

  // 前文缩短后，中段新块的偏移可能撞上已保留的旧 id。新 id 避开整张旧表。
  const previousIds = new Set(old.map(b => b.id))
  let seq = 0
  for (let i = head; i < next.length - tail; i++) {
    const block = next[i]!
    if (previousIds.has(block.id)) {
      while (previousIds.has(`t${seq}`)) seq++
      block.id = `t${seq++}`
    }
  }

  session.blocks = next
  // 只有继承身份的块才能命中旧基线。整篇已经回到磁盘原文时，按新表全部判净。
  if (text === session.source?.text) setBlockBaseline(session)
  else setBlockBaseline(session, { originals: session.originals, structuralDirty: true })
  return kept
}
