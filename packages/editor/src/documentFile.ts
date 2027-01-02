import { applyEncoding } from '@lector/core'
import { acceptDiskMtime, fileState, sameBaseline, type FileState } from './documentSession.ts'
import type { DocumentSurface } from './documentSurface.ts'
import { createFileWrites, type FileWrite, type FileWriteHost } from './fileWrite.ts'

export { sameBaseline, sameFileVersion, type FileState } from './documentSession.ts'
export type { FileWrite } from './fileWrite.ts'

export interface FileDocument {
  state(): FileState
  loadSession(path: string, raw: string, mtimeMs?: number, byteLen?: number): void
  resetDocument(): void
  captureSave(): FileWrite | null
  acceptDiskMtime(mtimeMs: number): void
  captureDraft(): string | null
  restoreDraft(raw: string): boolean
  onContentChange(listener: () => void): () => void
}

interface FileDocumentDeps extends FileWriteHost,
  Pick<FileDocument, 'loadSession' | 'resetDocument' | 'onContentChange'> {
  surface(): Pick<DocumentSurface, 'kind' | 'captureSave' | 'markSaved' | 'saveText' | 'restoreWhole'>
}

/** 草稿沿用当前文件的编码。只有磁盘本身是混合行尾时，才保留草稿每一处原始分隔符。 */
function draftText(raw: string, mixed: boolean): string {
  const text = raw.startsWith('\uFEFF') ? raw.slice(1) : raw
  return mixed ? text : text.replace(/\r\n?/g, '\n')
}

export function createFileDocument(deps: FileDocumentDeps): FileDocument {
  const { session, loadSession, resetDocument, onContentChange, surface } = deps

  function draftSurface() {
    if (!session.source) return null
    const active = surface()
    return active.kind === 'large' ? null : active
  }

  function captureDraft(): string | null {
    // 定时草稿只读正文，不结算焦点，也不触碰选区。
    const active = draftSurface()
    return active && session.source ? applyEncoding(session.source, active.saveText()) : null
  }

  function restoreDraft(raw: string): boolean {
    const { source, sessionId, baselineId } = session
    if (!source || session.dirty) return false
    const active = draftSurface()
    if (!active) return false
    const restored = active.restoreWhole(draftText(raw, source.newline === 'mixed'))
    // 恢复会推进修订号，通知内若重开同一路径，旧恢复条不应再报告成功。
    return restored && sameBaseline(session, { sessionId, baselineId })
  }

  return {
    loadSession, resetDocument, onContentChange, captureDraft, restoreDraft,
    state: () => fileState(session, draftSurface() !== null),
    captureSave: createFileWrites(deps),
    acceptDiskMtime: mtimeMs => acceptDiskMtime(session, mtimeMs),
  }
}
