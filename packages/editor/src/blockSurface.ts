import { serialize, type BlockView } from '@lector/core'
import { rebaseBlocks, refreshBlockDirty } from './blockBaseline.ts'
import type { BlockOperations } from './blockOperations.ts'
import type { BlockText } from './blockText.ts'
import type { DocumentSession } from './documentSession.ts'
import type { BlockFindHost, DocumentSurface } from './documentSurface.ts'
import { captureBlockSave } from './saveSnapshot.ts'
import { captureViewPaste, insertIntoView, replaceInSlice, replaceInView } from './surfaceText.ts'
import { planFindReplacement } from './findReplace.ts'
import type { createFocusedBlock } from './focusedBlock.ts'

interface BlockSurfaceDeps {
  session: DocumentSession
  contentEl: HTMLElement
  text: Pick<BlockText, 'writeBatch'>
  focus: Pick<ReturnType<typeof createFocusedBlock>, 'getView' | 'undoHistory' | 'redoHistory' | 'invalidate'>
  operations: Pick<BlockOperations, 'appendImageParagraph' | 'setBlockRaw'>
  blocksMounted(): boolean
  flushParsing(): void
  scrollTo(id: string): void
  restoreBlocks(raw: string): void
  markDirty(): void
  render(): Promise<void>
}

/** 块档正文的唯一入口。已有 CM 的输入走事务，其他块直接更新原文和预览树。 */
export function createBlockSurface({
  session, contentEl, text, focus, operations, blocksMounted, flushParsing, scrollTo, restoreBlocks, markDirty, render,
}: BlockSurfaceDeps): DocumentSurface {
  function findTarget(): BlockFindHost {
    const { sessionId } = session
    const current = () => session.sessionId === sessionId && blocksMounted()
    return {
      kind: 'blocks',
      getBlocks: () => current() ? session.blocks : [],
      scrollTo(id) {
        if (current()) scrollTo(id)
      },
      replaceAll(from, to, opts) {
        if (!current()) return
        const changes = planFindReplacement(session.blocks, from, to, opts)
        if (!changes.size) return
        text.writeBatch(changes)
        for (const block of changes.keys()) focus.invalidate(block.id)
        // 一个替换动作只通知一次，草稿和状态栏不会读到中间结果。
        markDirty()
        void render()
      },
    }
  }

  return {
    kind: 'blocks',
    text: () => session.blocks.map(b => b.raw).join(''),
    saveText: () => serialize(session.blocks),
    isDirty: () => refreshBlockDirty(session),
    captureSave: version => captureBlockSave(session, version),
    markSaved: snapshot => rebaseBlocks(session, snapshot),
    wholeView: () => null,
    scroller: () => contentEl,
    capturePaste: () => captureViewPaste(focus.getView),
    insertAtCaret(md) {
      if (!md) return
      const view = focus.getView()
      if (view) insertIntoView(view, md, false)
      else operations.appendImageParagraph(md)
    },
    replaceText(token, replacement) {
      if (!token) return false
      let block = session.blocks.find(b => b.raw.includes(token))
      // 尾部占位会被下一次解析覆盖，先排空并在最终块表重新定位。
      if (block?.kind === 'pending') {
        const { sessionId } = session
        flushParsing()
        // 解析收尾会同步通知视图，期间可能已经换档或重开同一路径。
        if (session.sessionId !== sessionId || !blocksMounted()) return false
        block = session.blocks.find(b => b.raw.includes(token))
        if (!block || block.kind === 'pending') {
          void render()
          return false
        }
      }
      // 先按文档顺序定位，不能让聚焦块中重复出现的文字抢走前面的命中。
      const view = focus.getView()
      if (view && (!block || block.id === session.focusedId)) return replaceInView(view, token, replacement)
      if (!block) return false
      // 统一 CRLF 的文档在写盘时才恢复行尾，混合行尾的切片则保留原文。
      const insert = session.source?.newline === '\r\n' ? replacement.replace(/\r\n?/g, '\n') : replacement
      const raw = replaceInSlice(block.raw, token, insert)
      if (raw !== block.raw) {
        operations.setBlockRaw(block, raw)
        void render()
      }
      return true
    },
    findTarget,
    undoHistory: focus.undoHistory,
    redoHistory: focus.redoHistory,
    restoreWhole(raw) {
      restoreBlocks(raw)
      markDirty()
      void render()
      return true
    },
  }
}
