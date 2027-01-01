import {
  createChunkedParser, finalizeChunkedBlocks, parseBlocks,
  type BlockView, type ChunkedParser, type ChunkStepResult,
} from '@lector/core'
import type { DocumentSession } from './documentSession.ts'
import { coveredEndBeforePending } from './pendingCover.ts'

interface ParseHost {
  session: Pick<DocumentSession, 'blocks' | 'originals' | 'focusedId'>
  yieldDelay(): number
  schedule?(run: () => void, delay: number): () => void
  onDrop(id: string): void
  onBatch(blocks: BlockView[]): void
  onStatus(): void
  onOutline(): void
  onComplete(paint: boolean, changed: boolean): void
}

function scheduleTimeout(run: () => void, delay: number): () => void {
  const timer = setTimeout(run, delay)
  return () => clearTimeout(timer)
}

/** 只维护块表、磁盘基线与解析进度。外部负责在块视图可以接收新块时恢复调度。 */
export function createProgressiveParse(host: ParseHost) {
  const { session, schedule = scheduleTimeout } = host
  /**
   * 超过这个长度就先解析开头、立刻出首屏，其余用时间片补。
   * 64KB 在分块解析下大约几十毫秒，混合文档大约两千块。
   */
  const PROGRESSIVE_HEAD = 64 * 1024
  /** 每个时间片的解析预算。一片约 16KB，混合文档一片大约 10ms。 */
  const PARSE_SLICE_MS = 12
  let active: ChunkedParser | null = null
  let paused = false
  let cancelTimer: (() => void) | null = null
  let statusNotifiedAt = 0
  let outlineNotifiedAt = 0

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

  // 同一时间片内，后面的接缝检查可能撤回刚追加的块。只把最终保留的块交给视图。
  const batch = new Map<string, BlockView>()
  function dropBlock(block: BlockView): void {
    batch.delete(block.id)
    session.originals.delete(block.id)
    host.onDrop(block.id)
  }

  // 保存过的块可能已经干净，却仍与解析器手中的旧片段不同。
  function canReplaceParsedBlock(block: BlockView, text: string): boolean {
    return !block.dirty && block.id !== session.focusedId && block.raw === text.slice(block.start, block.end)
  }

  /** 把一步解析结果写进块表。返回需要画出来的新块。 */
  function applyParseStep(blocks: BlockView[], step: ChunkStepResult, text: string): BlockView[] {
    const pendingAt = () => blocks.findIndex((b) => b.kind === 'pending')
    const paint: BlockView[] = []
    if (step.retract > 0) {
      const end = pendingAt() < 0 ? blocks.length : pendingAt()
      const from = Math.max(0, end - step.retract)
      for (const block of blocks.splice(from, end - from)) dropBlock(block)
    }
    const at = pendingAt()
    if (at < 0) blocks.push(...step.append)
    else blocks.splice(at, 0, ...step.append)
    paint.push(...step.append)
    for (const rep of step.replacements) {
      const range = blocks.filter(
        (b) => b.kind !== 'pending' && b.start >= rep.start && b.end <= rep.end,
      )
      if (range.length === 0) continue
      if (range.some((b) => !canReplaceParsedBlock(b, text))) continue
      const i = blocks.indexOf(range[0]!)
      blocks.splice(i, range.length, ...rep.blocks)
      for (const block of range) dropBlock(block)
      paint.push(...rep.blocks)
    }
    const pending = blocks.find((b) => b.kind === 'pending')
    if (pending && text) {
      const covered = coveredEndBeforePending(blocks)
      // 只向前推进。插在占位块后面的 end:0 块不能把覆盖区间拉回文首。
      if (covered >= pending.start) {
        pending.start = covered
        pending.end = text.length
        pending.raw = text.slice(covered)
      }
    }
    return paint
  }

  /**
   * 短文档一次解析完。长文档只同步解析开头，尾巴留一个 pending 块（raw 是剩余原文，
   * 拼接仍然等于全文），剩下的交给调用方启动时间片续跑（不在这里启动，是为了让
   * 调用方先按首屏块数判断该走 IR 还是大文件模式）。
   */
  function beginOpen(text: string) {
    if (text.length <= PROGRESSIVE_HEAD) {
      const blocks = parseBlocks(text)
      return { blocks, headBlocks: blocks.length, parser: null, covered: text.length }
    }
    const parser = createChunkedParser(text, {
      canRetract: (blocks) => blocks.every((b) => canReplaceParsedBlock(b, text)),
    })
    const blocks: BlockView[] = []
    let covered = 0
    while (!parser.done) {
      applyParseStep(blocks, parser.step(0), parser.text)
      covered = blocks.at(-1)?.end ?? 0
      if (covered >= PROGRESSIVE_HEAD || covered >= text.length) break
    }
    // 未解析尾部没有占用首屏采样区间，不能把占位块计入投影密度。
    const headBlocks = blocks.length
    if (!parser.done && covered < text.length) blocks.push(makePending(text, covered))
    return { blocks, headBlocks, parser: parser.done ? null : parser, covered }
  }

  /**
   * 解析收尾。正在编辑的 details 跨度不合并（合并会换 id，光标所在的编辑器被拆掉）。
   * 已经改过、但此刻没聚焦的跨度用各块当前 raw 拼回去，不用磁盘原文覆盖。
   * paint 为 false 时只改块表：结构编辑自己会接着 render，这里再画一次会和它叠在一起。
   */
  function commitParsedBlocks(paint: boolean, text: string): void {
    active = null
    const pending = session.blocks.find((b) => b.kind === 'pending')
    const body = session.blocks.filter((b) => b.kind !== 'pending')
    const finalized = finalizeChunkedBlocks(body, text, {
      preserveBlock: (block) => !canReplaceParsedBlock(block, text),
    })
    const changed = finalized.length !== body.length || finalized.some((b, i) => b !== body[i])
    session.blocks = finalized
    for (const b of finalized) {
      if (!session.originals.has(b.id)) session.originals.set(b.id, text.slice(b.start, b.end))
    }
    if (pending) dropBlock(pending)
    host.onComplete(paint, changed)
  }

  function advance(parser: ChunkedParser): BlockView[] {
    const fresh = applyParseStep(session.blocks, parser.step(0), parser.text)
    for (const b of fresh) if (!session.originals.has(b.id)) session.originals.set(b.id, b.raw)
    return fresh
  }

  function cancelPending(): void {
    cancelTimer?.()
    cancelTimer = null
  }

  function enqueue(delay: number): void {
    const parser = active
    if (!parser || paused || cancelTimer) return
    const cancel = schedule(() => {
      // 暂停后恢复的仍可能是同一个解析器。只有本轮回调能消费本轮任务。
      if (cancelTimer !== cancel || active !== parser || paused) return
      cancelTimer = null
      const started = performance.now()
      do {
        for (const block of advance(parser)) batch.set(block.id, block)
      } while (!parser.done && performance.now() - started < PARSE_SLICE_MS)
      const fresh = [...batch.values()]
      batch.clear()
      host.onBatch(fresh)
      if (active !== parser) return
      const now = performance.now()
      if (now - statusNotifiedAt > 200) {
        statusNotifiedAt = now
        host.onStatus()
      }
      if (active !== parser) return
      if (now - outlineNotifiedAt > 500) {
        outlineNotifiedAt = now
        host.onOutline()
      }
      if (active !== parser) return
      if (parser.done) commitParsedBlocks(true, parser.text)
      else enqueue(host.yieldDelay())
    }, delay)
    cancelTimer = cancel
  }

  function start(parser: ChunkedParser): void {
    cancelPending()
    active = parser
    enqueue(0)
  }

  function pause(): void {
    paused = true
    cancelPending()
  }

  function resume(): void {
    paused = false
    enqueue(0)
  }

  /** 结构编辑必须先排空尾部，避免占位块与接缝撤回落到新插入的块上。 */
  function flush(): void {
    const parser = active
    if (!parser) return
    cancelPending()
    while (!parser.done) advance(parser)
    commitParsedBlocks(false, parser.text)
  }

  function reset(): void {
    cancelPending()
    batch.clear()
    active = null
    paused = false
    statusNotifiedAt = outlineNotifiedAt = 0
  }

  return { beginOpen, start, pause, resume, flush, reset }
}
