import type { BlockView } from '@lector/core'
import type { BlockOperations } from './blockOperations.ts'
import type { BlockText } from './blockText.ts'
import type { DocumentSession } from './documentSession.ts'
import type { BlockFindHost } from './documentSurface.ts'
import { planFindReplacement } from './findReplace.ts'
import type { createFocusedBlock } from './focusedBlock.ts'
import { captureViewPaste, insertIntoView, replaceInSlice, replaceInView } from './surfaceText.ts'

export interface BlockEditHost {
  session: Pick<DocumentSession, 'sessionId' | 'source' | 'blocks' | 'focusedId'>
  text: Pick<BlockText, 'writeBatch'>
  focus: Pick<ReturnType<typeof createFocusedBlock>, 'getView' | 'invalidate'>
  operations: Pick<BlockOperations, 'appendImageParagraph'>
  blocksMounted(): boolean
  flushParsing(): void
  restoreBlocks(raw: string): void
  markDirty(): void
  render(): Promise<void>
}

/** 聚焦块交给 CM 事务。切片替换和整篇恢复都在正文就绪后通知，避免订阅者读到中间状态。 */
export function createBlockSurfaceEdits(host: BlockEditHost) {
  const { session, focus } = host
  const active = () => !!session.source && host.blocksMounted()

  // 统一 CRLF 的文件入内存时已转为 LF，写盘时才还原。混合行尾保留每段原文。
  function internalText(raw: string) {
    return session.source?.newline === '\r\n' ? raw.replace(/\r\n?/g, '\n') : raw
  }

  function publish() {
    const { sessionId } = session
    host.markDirty()
    // 草稿和视图订阅者可能同步重开同一路径或切到整篇编辑器。
    if (session.sessionId === sessionId && active()) void host.render()
  }

  function commit(changes: ReadonlyMap<BlockView, string>) {
    if (!changes.size) return
    host.text.writeBatch(changes)
    for (const block of changes.keys()) focus.invalidate(block.id)
    publish()
  }

  const replaceAll: BlockFindHost['replaceAll'] = (from, to, opts) => {
    if (active()) commit(planFindReplacement(session.blocks, from, internalText(to), opts))
  }

  function replaceText(find: string, replacement: string): boolean {
    if (!find || !active()) return false
    const token = internalText(find)
    const first = () => session.blocks.find(block => block.raw.includes(token))
    let block = first()
    const pending = block?.kind === 'pending'
    if (pending) {
      const { sessionId } = session
      host.flushParsing()
      if (session.sessionId !== sessionId || !active()) return false
      block = first()
      // flush 只更新块表。即使占位消失或内容相同，也要补画刚解析出的尾部。
      if (!block || block.kind === 'pending') {
        void host.render()
        return false
      }
    }

    // 后面的聚焦块不能抢走更早的命中。
    const view = focus.getView()
    if (view && (!block || block.id === session.focusedId)) return replaceInView(view, token, replacement)
    if (!block) return false
    const raw = replaceInSlice(block.raw, token, internalText(replacement))
    if (raw !== block.raw) commit(new Map([[block, raw]]))
    else if (pending) void host.render()
    return true
  }

  return {
    replaceText, replaceAll,
    capturePaste() {
      const { sessionId } = session
      return captureViewPaste(() => session.sessionId === sessionId && active() ? focus.getView() : null)
    },
    insertAtCaret(md: string) {
      if (!md || !active()) return
      const view = focus.getView()
      if (view) insertIntoView(view, md, false)
      else host.operations.appendImageParagraph(internalText(md))
    },
    restoreWhole(raw: string) {
      if (!active()) return false
      host.restoreBlocks(internalText(raw))
      publish()
      return true
    },
  }
}
