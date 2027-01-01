import { rebaseBlocks } from './blockBaseline.ts'
import { sameVersion, type DocumentSession } from './documentSession.ts'
import type { DocumentSurface } from './documentSurface.ts'
import { createWholeDocumentSurface } from './wholeDocumentSurface.ts'
import type { createLargeDocument } from './largeDocument.ts'
import type { createSourceEditor } from './sourceDocument.ts'

type WholeEditorKeys = 'getView' | 'isActive' | 'isDirty' | 'saveText' | 'markSaved' | 'revealFind' | 'clearFind'

interface SurfaceDeps {
  session: DocumentSession
  blocks: DocumentSurface
  sourceEditor: Pick<ReturnType<typeof createSourceEditor>, WholeEditorKeys | 'text' | 'replaceAll'>
  large: Pick<ReturnType<typeof createLargeDocument>, WholeEditorKeys | 'largeText'>
}

/** 每个承载只装配一次。每次操作都按实际挂载状态选择，切档期间不能依赖目标档位。 */
export function createActiveSurface({ session, blocks, sourceEditor, large }: SurfaceDeps) {
  const source = createWholeDocumentSurface({
    kind: 'source',
    view: sourceEditor.getView,
    text: sourceEditor.text,
    saveText: sourceEditor.saveText,
    isDirty: sourceEditor.isDirty,
    markSaved(snapshot) {
      sourceEditor.markSaved(snapshot.text, sameVersion(session, snapshot))
      // 未离开源码档前块表仍停在挂载时。切回去时也要按实际写出的正文判脏。
      rebaseBlocks(session, snapshot)
    },
    revealFind: sourceEditor.revealFind,
    clearFind: sourceEditor.clearFind,
    restoreWhole(raw) {
      // 就地换正文，保留当前 CM 和撤销栈。
      sourceEditor.replaceAll(raw)
      return true
    },
  })

  const largeSurface = createWholeDocumentSurface({
    kind: 'large',
    view: large.getView,
    text: large.largeText,
    saveText: large.saveText,
    isDirty: large.isDirty,
    markSaved: snapshot => large.markSaved(sameVersion(session, snapshot), snapshot.text),
    revealFind: large.revealFind,
    clearFind: large.clearFind,
    // 大文件不保留切档快照，不能整篇回放。
    restoreWhole: () => false,
  })

  return function surface(): DocumentSurface {
    if (large.isActive()) return largeSurface
    return sourceEditor.isActive() ? source : blocks
  }
}
