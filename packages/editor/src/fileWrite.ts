import { applyEncoding } from '@lector/core'
import { documentVersion, sameBaseline, sameVersion, type DocumentSession } from './documentSession.ts'
import type { DocumentSurface } from './documentSurface.ts'
import { acceptSave, type SaveSnapshot } from './saveSnapshot.ts'

/** 文件层只写编码后的内容。块原文和修订号留在闭包内，回执只能提交对应的快照。 */
export interface FileWrite {
  readonly content: string
  readonly path: string
  readonly mtimeMs: number
  setSaving(saving: boolean): void
  commit(path: string, mtimeMs: number | undefined): 'clean' | 'dirty' | 'stale'
}

export interface FileWriteHost {
  session: DocumentSession
  surface(): Pick<DocumentSurface, 'kind' | 'captureSave' | 'markSaved'>
  finalizeFocused(): void
  onSaved(pathChanged: boolean): void
  onStatus(): void
}

interface CapturedWrite extends Pick<FileWrite, 'content' | 'path' | 'mtimeMs'> {
  readonly snapshot: SaveSnapshot
  readonly baselineId: number
}

/** 结算可以触发切档或重开。结算后重新选择承载，取正文期间连修订号也不能变。 */
function capture({ session, surface, finalizeFocused }: FileWriteHost): CapturedWrite | null {
  const { source, sessionId, baselineId } = session
  if (!source) return null
  if (surface().kind === 'blocks') finalizeFocused()
  if (!sameBaseline(session, { sessionId, baselineId })) return null
  const snapshot = surface().captureSave(documentVersion(session))
  if (!sameVersion(session, snapshot) || session.baselineId !== baselineId) return null
  return {
    snapshot, baselineId, path: source.path, mtimeMs: source.mtimeMs,
    content: applyEncoding(source, snapshot.text),
  }
}

/** 只提交实际写出的版本。写盘期间可以切档，回执交给当前承载。 */
function commit(
  { session, surface, onSaved }: FileWriteHost, captured: CapturedWrite, path: string, mtimeMs: number | undefined,
): ReturnType<FileWrite['commit']> {
  const { snapshot, baselineId } = captured
  if (session.baselineId !== baselineId || !acceptSave(session, snapshot, path, mtimeMs)) return 'stale'
  const committed = { sessionId: snapshot.sessionId, baselineId: session.baselineId }
  surface().markSaved(snapshot)
  if (!sameBaseline(session, committed)) return 'stale'
  onSaved(path !== captured.path)
  if (!sameBaseline(session, committed)) return 'stale'
  return session.dirty ? 'dirty' : 'clean'
}

/** 每个编辑器只记录当前写盘的所有者。提交后基线已更新，结束通知仍由原快照负责。 */
export function createFileWrites(host: FileWriteHost) {
  const { session, onStatus } = host
  let savingOwner: symbol | null = null

  return function captureSave(): FileWrite | null {
    const captured = capture(host)
    if (!captured) return null
    const { snapshot, baselineId, path, mtimeMs, content } = captured
    const owner = Symbol()
    return {
      content, path, mtimeMs,
      setSaving(saving) {
        if (session.sessionId !== snapshot.sessionId) return
        if (saving) {
          if (session.baselineId !== baselineId || savingOwner === owner) return
          savingOwner = owner
        } else {
          if (savingOwner !== owner) return
          savingOwner = null
        }
        session.saving = saving
        onStatus()
      },
      commit: (target, mtime) => commit(host, captured, target, mtime),
    }
  }
}
