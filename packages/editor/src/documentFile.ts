import { applyEncoding, createSourceDocument } from '@lector/core'
import type { DocumentSurface } from './documentSurface.ts'
import { documentVersion, sameVersion, type DocumentSession, type DocumentVersion } from './documentSession.ts'
import { acceptSave } from './saveSnapshot.ts'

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

interface FileDocumentDeps extends Pick<FileDocument, 'loadSession' | 'resetDocument' | 'onContentChange'> {
  session: DocumentSession
  surface(): Pick<DocumentSurface, 'kind' | 'saveText' | 'captureSave' | 'markSaved' | 'restoreWhole'>
  finalizeFocused(): void
  onSaved(pathChanged: boolean): void
  onStatus(): void
}

export function createFileDocument(deps: FileDocumentDeps): FileDocument {
  const { session, loadSession, resetDocument, onContentChange, surface } = deps

  let savingOwner: symbol | null = null

  function draftSurface() {
    const active = surface()
    return active.kind === 'large' ? null : active
  }

  function state(): FileState {
    const { sessionId, revision, baselineId, source, dirty, saving } = session
    return {
      sessionId, revision, baselineId, dirty, saving,
      path: source?.path ?? null,
      mtimeMs: source?.mtimeMs ?? 0,
      canRecover: source !== null && draftSurface() !== null,
    }
  }

  return {
    state, loadSession, resetDocument, onContentChange,
    captureDraft() {
      const active = draftSurface()
      if (!session.source || !active) return null
      // 定时草稿只读正文，不结算焦点，也不触碰选区。
      return applyEncoding(session.source, active.saveText())
    },
    restoreDraft(raw) {
      const { source, dirty } = session
      const active = draftSurface()
      if (!source || dirty || !active) return false
      // 只换正文，保留路径、磁盘基线与编码。混合行尾文件保留草稿里的实际行尾。
      const draft = createSourceDocument(source.path, raw, source.mtimeMs)
      return active.restoreWhole(source.newline === 'mixed' ? raw.slice(draft.hasBom ? 1 : 0) : draft.text)
    },
    captureSave() {
      const { source, baselineId, sessionId } = session
      if (!source) return null
      if (surface().kind === 'blocks') deps.finalizeFocused()
      // 结算聚焦块时会同步通知视图。重开或更新基线后，不能把新正文写到旧路径。
      if (session.sessionId !== sessionId || session.baselineId !== baselineId) return null
      const snapshot = surface().captureSave(documentVersion(session))
      if (!sameVersion(session, snapshot) || session.baselineId !== baselineId) return null
      const owner = Symbol()
      return {
        content: applyEncoding(source, snapshot.text),
        path: source.path,
        mtimeMs: source.mtimeMs,
        setSaving(saving) {
          if (session.sessionId !== snapshot.sessionId) return
          // 提交成功会推进基线。结束通知仍属于本次写盘，不能清掉后续写盘的状态。
          if (saving ? session.baselineId !== baselineId : savingOwner !== owner) return
          savingOwner = saving ? owner : null
          session.saving = saving
          deps.onStatus()
        },
        commit(path, mtimeMs) {
          if (session.baselineId !== baselineId || !acceptSave(session, snapshot, path, mtimeMs)) return 'stale'
          // 写盘期间可以切档。回执交给当前承载，基线始终使用实际写出的快照。
          const committedBaseline = session.baselineId
          const current = () => session.sessionId === sessionId && session.baselineId === committedBaseline
          surface().markSaved(snapshot)
          if (!current()) return 'stale'
          deps.onSaved(path !== source.path)
          if (!current()) return 'stale'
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
