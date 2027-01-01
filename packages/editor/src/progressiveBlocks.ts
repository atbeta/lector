import {
  createChunkedParser, finalizeChunkedBlocks, parseBlocks,
  type BlockView, type ChunkedParser, type ChunkStepResult,
} from '@lector/core'
import type { DocumentSession } from './documentSession.ts'

type ParseTable = Pick<DocumentSession, 'blocks' | 'originals' | 'focusedId'>

const PROGRESSIVE_HEAD = 64 * 1024

/**
 * 渐进解析的覆盖终点：只看占位块之前的块，取最大的 end。
 *
 * 占位块之后是用户追加到文末的块（图片、空段），它们的 end 往往是 0。
 * 若拿「最后一个非占位块的 end」当覆盖终点，尾巴的 raw 会被算成整篇原文，
 * 保存时已解析的正文就写两遍。
 */
export function coveredEndBeforePending(blocks: readonly { kind: string; end: number }[]): number {
  let covered = 0
  for (const block of blocks) {
    if (block.kind === 'pending') break
    if (block.end > covered) covered = block.end
  }
  return covered
}

function makePending(text: string, start: number): BlockView {
  return {
    id: 'pending',
    kind: 'pending',
    start,
    end: text.length,
    raw: text.slice(start),
    // 占位的 mdast 必须是真值：统计遇到 null 会按 raw 重解析，尾部可能有好几 MB。
    mdast: { type: 'html', value: '' },
    dirty: false,
  }
}

// 保存过的块可能已经干净，却仍与解析器手中的旧片段不同。
function replaceable(block: BlockView, text: string, focusedId: string | null): boolean {
  return !block.dirty && block.id !== focusedId && block.raw === text.slice(block.start, block.end)
}

/** 首屏预算通过后才会采用这张表。接缝撤回不触碰当前会话的基线和视图。 */
export function openProgressiveBlocks(text: string, session: Pick<ParseTable, 'focusedId'>) {
  if (text.length <= PROGRESSIVE_HEAD) {
    const blocks = parseBlocks(text)
    return { blocks, headBlocks: blocks.length, parser: null, covered: text.length }
  }
  const parser = createChunkedParser(text, {
    canRetract: blocks => blocks.every(b => replaceable(b, text, session.focusedId)),
  })
  const blocks: BlockView[] = []
  let covered = 0
  // step(0) 每次只推进一片。覆盖全文后即停，第二遍引用补桩留给后台。
  while (!parser.done && covered < PROGRESSIVE_HEAD && covered < text.length) {
    const { retract, append } = parser.step(0)
    blocks.splice(blocks.length - retract, retract, ...append)
    covered = blocks.at(-1)?.end ?? 0
  }
  const headBlocks = blocks.length
  if (!parser.done && covered < text.length) blocks.push(makePending(text, covered))
  return { blocks, headBlocks, parser: parser.done ? null : parser, covered }
}

/** 一轮先写完块表与基线，再把变化交给视图。后续接缝可能撤回同一轮刚追加的块。 */
export function advanceBlocks(session: ParseTable, parser: ChunkedParser, hasTime: () => boolean) {
  const { blocks, originals, focusedId } = session
  const { text } = parser
  const fresh = new Map<string, BlockView>()
  const dropped = new Set<string>()
  const pendingAt = blocks.findIndex(b => b.kind === 'pending')
  const pending = blocks[pendingAt]
  let end = pendingAt < 0 ? blocks.length : pendingAt

  function splice(at: number, count: number, items: BlockView[]): void {
    const removed = blocks.splice(at, count, ...items)
    end += items.length - removed.length
    for (const b of removed) {
      if (!fresh.delete(b.id)) dropped.add(b.id)
      originals.delete(b.id)
    }
    for (const b of items) {
      fresh.set(b.id, b)
      originals.set(b.id, b.raw)
    }
  }

  function apply({ retract, append, replacements }: ChunkStepResult): void {
    if (retract || append.length) splice(end - retract, retract, append)
    for (const rep of replacements) {
      // 补桩只能整体替换原片，不能越过占位块去碰用户追加的内容。
      const from = blocks.findIndex(b => b.start === rep.start)
      if (from < 0 || from >= end) continue
      let to = from
      while (to < end && blocks[to]!.end <= rep.end && replaceable(blocks[to]!, text, focusedId)) to++
      if (to > from && blocks[to - 1]!.end === rep.end) splice(from, to - from, rep.blocks)
    }
  }

  while (!parser.done) {
    apply(parser.step(0))
    if (!hasTime()) break
  }
  if (pending) {
    // 只在整批提交时更新一次尾部。下标以打开时的原文为准，期间保存不改变解析器偏移。
    pending.start = Math.max(pending.start, coveredEndBeforePending(blocks))
    pending.raw = text.slice(pending.start)
    originals.set(pending.id, pending.raw)
  }
  return { dropped, fresh: [...fresh.values()] }
}

/** 只允许替换仍与打开时一致的块。原地保留已保存过的新基线，清除合并、拆分前的旧 id。 */
export function finishProgressiveBlocks(session: ParseTable, text: string) {
  const dropped = new Set<string>()
  const body = session.blocks.filter(b => b.kind !== 'pending')
  const finalized = finalizeChunkedBlocks(body, text, {
    preserveBlock: b => !replaceable(b, text, session.focusedId),
  })
  const changed = finalized.length !== body.length || finalized.some((b, i) => b !== body[i])
  if (changed) {
    const kept = new Set(finalized.map(b => b.id))
    for (const b of body) if (!kept.has(b.id)) dropped.add(b.id)
    for (const b of finalized) {
      if (!session.originals.has(b.id)) session.originals.set(b.id, text.slice(b.start, b.end))
    }
  }
  const pending = session.blocks.find(b => b.kind === 'pending')
  if (pending) dropped.add(pending.id)
  for (const id of dropped) session.originals.delete(id)
  session.blocks = finalized
  return { changed, dropped }
}
