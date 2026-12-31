import { serialize, type BlockView } from '@lector/core'
import { captureBlockSave, rebaseBlocks, refreshBlockDirty } from './blockBaseline.ts'
import type { BlockOperations } from './blockOperations.ts'
import type { BlockText } from './blockText.ts'
import type { DocumentSession } from './documentSession.ts'
import {
  captureViewPaste, insertIntoView, replaceInView, type BlockFindHost, type DocumentSurface,
} from './documentSurface.ts'
import { replaceFind } from './findMatch.ts'
import type { createFocusedBlock } from './focusedBlock.ts'

interface BlockSurfaceDeps {
  session: DocumentSession
  contentEl: HTMLElement
  text: Pick<BlockText, 'writeBatch'>
  focus: Pick<ReturnType<typeof createFocusedBlock>, 'getView' | 'undoHistory' | 'redoHistory' | 'invalidate'>
  operations: Pick<BlockOperations, 'appendImageParagraph' | 'setBlockRaw'>
  flushParsing(): void
  scrollTo(id: string): void
  restoreBlocks(raw: string): void
  markDirty(): void
  render(): Promise<void>
}

/** 块档正文的唯一入口。已有 CM 的输入走事务，其他块直接更新原文和预览树。 */
export function createBlockSurface({
  session, contentEl, text, focus, operations, flushParsing, scrollTo, restoreBlocks, markDirty, render,
}: BlockSurfaceDeps): DocumentSurface {
  const find: BlockFindHost = {
    kind: 'blocks',
    getBlocks: () => session.blocks,
    scrollTo,
    replaceAll(from, to, opts) {
      if (session.blocks.some(b => b.kind === 'pending')) return
      const changes = new Map<BlockView, string>()
      for (const block of session.blocks) {
        const raw = replaceFind(block.raw, from, to, opts, true)
        if (raw !== block.raw) changes.set(block, raw)
      }
      if (!changes.size) return
      text.writeBatch(changes)
      for (const block of changes.keys()) focus.invalidate(block.id)
      // 一个替换动作只通知一次，草稿和状态栏不会读到中间结果。
      markDirty()
      void render()
    },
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
      const view = focus.getView()
      if (view) insertIntoView(view, md, false)
      else operations.appendImageParagraph(md)
    },
    replaceText(token, replacement) {
      const view = focus.getView()
      if (view && replaceInView(view, token, replacement)) return true
      let block = session.blocks.find(b => b.raw.includes(token))
      // 尾部占位会被下一次解析覆盖，先排空并在最终块表重新定位。
      if (block?.kind === 'pending') {
        flushParsing()
        block = session.blocks.find(b => b.raw.includes(token))
        if (!block || block.kind === 'pending') {
          void render()
          return false
        }
      }
      if (!block) return false
      // 路径里的 $&、$$ 等必须按字面量写回。
      const raw = block.raw.replace(token, () => replacement)
      if (raw !== block.raw) {
        operations.setBlockRaw(block, raw)
        void render()
      }
      return true
    },
    findTarget: () => find,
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
