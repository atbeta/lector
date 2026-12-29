import { applyEncoding } from '@lector/core'
import { acceptSave, type DocumentSession, type DocumentVersion, type SaveSnapshot } from './documentSession.ts'

/** 文件操作跨越异步边界，只保留值快照，不把正文、块表或可变会话交给文件层。 */
export interface FileState extends DocumentVersion {
  readonly baselineId: number
  readonly path: string | null
  readonly mtimeMs: number
  readonly dirty: boolean
  readonly saving: boolean
  readonly canRecover: boolean
}

export function sameBaseline(a: FileState, b: FileState): boolean {
  return a.sessionId === b.sessionId && a.baselineId === b.baselineId
}

export function sameFileVersion(a: FileState, b: FileState): boolean {
  return sameBaseline(a, b) && a.revision === b.revision
}

/** 文件层只写编码后的内容。块原文和修订号留在闭包内，回执只能提交对应的快照。 */
export interface FileWrite {
  readonly content: string
  readonly path: string
  readonly mtimeMs: number
  setSaving(saving: boolean): void
  commit(path: string, mtimeMs: number | undefined): 'clean' | 'dirty' | 'stale'
}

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

interface FileDocumentDeps extends Pick<FileDocument,
  'loadSession' | 'resetDocument' | 'restoreDraft' | 'onContentChange'> {
  session: DocumentSession
  canRecover(): boolean
  draftText(): string
  captureSave(): SaveSnapshot
  onSaved(snapshot: SaveSnapshot, pathChanged: boolean): void
  onStatus(): void
}

export function createFileDocument(deps: FileDocumentDeps): FileDocument {
  const { session, loadSession, resetDocument, restoreDraft, onContentChange } = deps

  function state(): FileState {
    const { sessionId, revision, baselineId, source, dirty, saving } = session
    return {
      sessionId, revision, baselineId, dirty, saving,
      path: source?.path ?? null,
      mtimeMs: source?.mtimeMs ?? 0,
      canRecover: source !== null && deps.canRecover(),
    }
  }

  return {
    state, loadSession, resetDocument, restoreDraft, onContentChange,
    captureDraft() {
      if (!session.source || !deps.canRecover()) return null
      return applyEncoding(session.source, deps.draftText())
    },
    captureSave() {
      const { source, baselineId } = session
      if (!source) return null
      const snapshot = deps.captureSave()
      return {
        content: applyEncoding(source, snapshot.text),
        path: source.path,
        mtimeMs: source.mtimeMs,
        setSaving(saving) {
          if (session.sessionId !== snapshot.sessionId) return
          session.saving = saving
          deps.onStatus()
        },
        commit(path, mtimeMs) {
          if (session.baselineId !== baselineId || !acceptSave(session, snapshot, path, mtimeMs)) return 'stale'
          deps.onSaved(snapshot, path !== source.path)
          return session.dirty ? 'dirty' : 'clean'
        },
      }
    },
    acceptDiskMtime(mtimeMs) {
      if (!session.source || session.saving) return
      session.source = { ...session.source, mtimeMs }
      session.baselineId++
    },
  }
}
