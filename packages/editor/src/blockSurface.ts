import { serialize } from '@lector/core'
import { rebaseBlocks, refreshBlockDirty } from './blockBaseline.ts'
import { createBlockSurfaceEdits, type BlockEditHost } from './blockSurfaceEdits.ts'
import type { DocumentSession } from './documentSession.ts'
import type { BlockFindHost, DocumentSurface } from './documentSurface.ts'
import { captureBlockSave } from './saveSnapshot.ts'

interface BlockSurfaceDeps extends BlockEditHost {
  session: DocumentSession
  contentEl: HTMLElement
  focus: BlockEditHost['focus'] & Pick<DocumentSurface, 'undoHistory' | 'redoHistory'>
  scrollTo(id: string): void
}

/** 块档正文的唯一入口。查找目标绑定打开时的会话，渐进解析期间始终读取最新块表。 */
export function createBlockSurface(deps: BlockSurfaceDeps): DocumentSurface {
  const { session, contentEl, focus } = deps
  const { replaceAll, ...edits } = createBlockSurfaceEdits(deps)

  function findTarget(): BlockFindHost {
    const { sessionId } = session
    const current = () => session.sessionId === sessionId && deps.blocksMounted()
    return {
      kind: 'blocks',
      getBlocks: () => current() ? session.blocks : [],
      scrollTo(id) {
        if (current()) deps.scrollTo(id)
      },
      replaceAll(from, to, opts) {
        if (current()) replaceAll(from, to, opts)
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
    ...edits,
    findTarget,
    undoHistory: focus.undoHistory,
    redoHistory: focus.redoHistory,
  }
}
