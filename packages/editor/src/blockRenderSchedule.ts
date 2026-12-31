import type { BlockView } from '@lector/core'
import type { BlockPaintCache } from './blockPaint.ts'
import type { createBlockElements } from './blockElements.ts'
import type { createMdastRenderer } from './mdastHtml.ts'
import type { createOffscreenShells } from './offscreenShells.ts'
import type { DocumentSession } from './documentSession.ts'
import { mdastHasLinkReference } from './markdownReferences.ts'

interface ScheduleHost {
  session: Readonly<Pick<DocumentSession, 'blocks' | 'source' | 'focusedId'>>
  cache: Pick<BlockPaintCache, 'has' | 'delete'>
  elements: Pick<ReturnType<typeof createBlockElements>, 'prepare' | 'append' | 'get'>
  html: Pick<ReturnType<typeof createMdastRenderer>, 'setLinkDefinitions' | 'addLinkDefinitions' | 'preRenderMath'>
  shells: Pick<ReturnType<typeof createOffscreenShells>,
    'start' | 'reset' | 'deferring' | 'paintViewport' | 'mountRest' | 'drawThisBatch' | 'queue'>
  blocksMounted(): boolean
  paintBlock(block: BlockView): void
  settleLayout(): void
}

/** 首屏可以提前返回。只有最后一轮挂载完成，才能通知解析器继续追加块。 */
export function createBlockRenderSchedule(host: ScheduleHost) {
  const { session, cache, elements, html, shells, blocksMounted, paintBlock } = host
  let generation = 0

  function cancel() {
    generation++
    shells.reset()
  }

  async function render(onSettled: () => void): Promise<void> {
    const ticket = ++generation
    const current = () => ticket === generation && !!session.source && blocksMounted()
    if (!current()) return
    shells.start()
    const deferred = shells.deferring()
    if (!deferred) await html.preRenderMath(session.blocks)
    if (!current()) return

    // 定义一变，只有引用它的预览需要重画，正在输入的 CM 不能被拆掉。
    if (html.setLinkDefinitions(session.blocks)) {
      for (const block of session.blocks) {
        if (block.kind !== 'pending' && block.id !== session.focusedId && block.raw.includes('[')) {
          cache.delete(block.id)
        }
      }
    }
    const desired = elements.prepare(session.blocks, deferred)
    if (deferred) {
      shells.paintViewport(desired, current)
    } else {
      for (const block of session.blocks) {
        if (!current()) return
        paintBlock(block)
      }
    }
    if (!current()) return
    host.settleLayout()
    if (deferred) {
      shells.mountRest(desired, current, () => {
        if (current()) onSettled()
      })
    } else {
      onSettled()
    }
  }

  function appendParsed(fresh: BlockView[]) {
    if (!blocksMounted() || !fresh.length) return
    const pendingAt = session.blocks.findIndex(b => b.kind === 'pending')
    const draw = shells.drawThisBatch(fresh.length)
    elements.append(session.blocks, fresh, pendingAt < 0 ? session.blocks.length : pendingAt)
    for (const block of fresh) {
      if (draw || block.kind === 'pending' || block.id === session.focusedId) paintBlock(block)
      else shells.queue(elements.get(block.id)!, block)
    }
    if (pendingAt >= 0) paintBlock(session.blocks[pendingAt]!)

    // 定义表变了只重画含引用的块。每片都重画全部已挂载块是 O(片数 × 块数)。
    if (html.addLinkDefinitions(fresh)) {
      for (const block of session.blocks) {
        if (block.id === session.focusedId || !cache.has(block.id)) continue
        if (!mdastHasLinkReference(block.mdast)) continue
        cache.delete(block.id)
        paintBlock(block)
      }
    }
  }

  return { render, appendParsed, cancel }
}
