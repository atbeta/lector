import { serialize } from '@lector/core'
import type { DocumentSession, DocumentVersion } from './documentSession.ts'

export interface SaveSnapshot extends DocumentVersion {
  readonly text: string
  /** 块表可能在写盘期间继续变化，只保存当时的不可变字符串。 */
  readonly originals?: ReadonlyMap<string, string>
}

/** 只复制版本字段。即使调用者传入完整会话，快照也不能持有活的块表或编辑器。 */
export function captureTextSave({ sessionId, revision }: DocumentVersion, text: string): SaveSnapshot {
  return { sessionId, revision, text }
}

export function captureBlockSave({ blocks }: Pick<DocumentSession, 'blocks'>, version: DocumentVersion): SaveSnapshot {
  const originals = new Map<string, string>()
  for (const block of blocks) originals.set(block.id, block.raw)
  return { ...captureTextSave(version, serialize(blocks)), originals }
}

/** 只移动磁盘基线。是否仍有本地差异，由当前承载对照这次实际写出的快照判断。 */
export function acceptSave(
  session: DocumentSession,
  snapshot: SaveSnapshot,
  path: string,
  mtimeMs: number | undefined,
): boolean {
  if (!session.source || session.sessionId !== snapshot.sessionId ||
    snapshot.revision < session.savedRevision || snapshot.revision > session.revision) {
    return false
  }
  session.source = {
    ...session.source,
    path,
    text: snapshot.text,
    mtimeMs: mtimeMs ?? (path === session.source.path ? session.source.mtimeMs : 0),
  }
  session.baselineId++
  session.savedRevision = snapshot.revision
  session.savedAt = Date.now()
  return true
}
