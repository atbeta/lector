import type { BlockView, ChunkedParser } from '@lector/core'
import type { DocumentSession } from './documentSession.ts'
import { createParseSchedule, type ParseClock } from './parseSchedule.ts'
import { advanceBlocks, finishProgressiveBlocks, openProgressiveBlocks } from './progressiveBlocks.ts'

interface ParseHost extends ParseClock {
  session: Pick<DocumentSession, 'blocks' | 'originals' | 'focusedId'>
  onDrop(id: string): void
  onBatch(blocks: BlockView[]): void
  onComplete(paint: boolean, changed: boolean): void
}

/** 暂停保留解析器，排空同步提交，重置直接丢弃。 */
export function createProgressiveParse(host: ParseHost) {
  const { session } = host
  const schedule = createParseSchedule(host)
  let active: ChunkedParser | null = null
  let paused = false

  function finish(parser: ChunkedParser, paint: boolean, replaced?: ReadonlySet<string>): void {
    const { changed, dropped } = finishProgressiveBlocks(session, parser.text)
    active = null
    // 补桩可能复用旧 id，旧视图需要清理，但新块的基线已经由增量更新接管。
    if (replaced) {
      for (const id of replaced) dropped.add(id)
    }
    const current = schedule.guard()
    for (const id of dropped) {
      host.onDrop(id)
      if (!current()) return
    }
    host.onComplete(paint, changed)
  }

  function enqueue(first: boolean): void {
    const parser = active
    if (!parser || paused) return
    schedule.enqueue(first, (current, hasTime) => {
      // 最后一批通知中也可能切档。恢复时只补收尾，不重复推进已完成的解析器。
      if (!parser.done) {
        const { fresh, dropped } = advanceBlocks(session, parser, hasTime)
        for (const id of dropped) {
          host.onDrop(id)
          if (!current()) return
        }
        host.onBatch(fresh)
        if (!current()) return
        schedule.notify(current)
        if (!current()) return
      }
      if (parser.done) finish(parser, true)
      else enqueue(false)
    })
  }

  function start(parser: ChunkedParser): void {
    schedule.reset()
    active = parser
    enqueue(true)
  }

  function pause(): void {
    paused = true
    schedule.cancel()
  }

  function resume(): void {
    if (!paused) return
    paused = false
    enqueue(true)
  }

  /** 结构编辑先排空尾部，提交后由调用方统一绘制。 */
  function flush(): void {
    const parser = active
    if (!parser) return
    schedule.cancel()
    const { dropped } = advanceBlocks(session, parser, () => true)
    finish(parser, false, dropped)
  }

  function reset(): void {
    schedule.reset()
    active = null
    paused = false
  }

  return {
    beginOpen: (text: string) => openProgressiveBlocks(text, session),
    start, pause, resume, flush, reset,
  }
}
