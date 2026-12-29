import { serialize, type BlockView, type SourceDocument } from '@lector/core'

/** 同路径重开也换会话。修订号只跟正文编辑走，切档、解析和状态栏刷新不算编辑。 */
export interface DocumentVersion {
  readonly sessionId: number
  readonly revision: number
}

export interface SaveSnapshot extends DocumentVersion {
  readonly text: string
  /** 块表可能在写盘期间继续变化，只保存当时的不可变字符串。 */
  readonly originals?: ReadonlyMap<string, string>
}

export interface DocumentSession {
  sessionId: number
  revision: number
  /** 最后写盘的修订号。判脏仍由各承载比较内容，撤销回原文也能变干净。 */
  savedRevision: number
  /** 每次写盘或采纳外部版本都换基线，包括毫秒时间戳相同的两次保存。 */
  baselineId: number
  source: SourceDocument | null
  blocks: BlockView[]
  focusedId: string | null
  dirty: boolean
  structuralDirty: boolean
  saving: boolean
  savedAt: number | null
  originals: Map<string, string>
}

export function createDocumentSession(): DocumentSession {
  return {
    sessionId: 0,
    revision: 0,
    savedRevision: 0,
    baselineId: 0,
    source: null,
    blocks: [],
    focusedId: null,
    dirty: false,
    structuralDirty: false,
    saving: false,
    savedAt: null,
    originals: new Map(),
  }
}

/** 块操作持有会话对象本身，换文档时原地清空，旧异步任务只能保留版本快照。 */
export function resetSession(session: DocumentSession, source: SourceDocument | null): void {
  Object.assign(session, createDocumentSession(), { sessionId: session.sessionId + 1, source })
}

export function documentVersion({ sessionId, revision }: DocumentVersion): DocumentVersion {
  return { sessionId, revision }
}

export function sameVersion(a: DocumentVersion, b: DocumentVersion): boolean {
  return a.sessionId === b.sessionId && a.revision === b.revision
}

/** 只移动磁盘基线。是否仍有本地差异，由当前承载对照这次实际写出的快照判断。 */
export function acceptSave(
  session: DocumentSession,
  snapshot: SaveSnapshot,
  path: string,
  mtimeMs: number | undefined,
): boolean {
  if (!session.source || session.sessionId !== snapshot.sessionId || snapshot.revision < session.savedRevision) {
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

/** 相同块表按 id 对齐，写盘中切档或增删块时用全文兜底，不拿回执覆盖当前正文。 */
export function rebaseBlocks(session: DocumentSession, snapshot: SaveSnapshot): void {
  const originals = snapshot.originals
  const changed = !sameVersion(session, snapshot)
  const ids = originals?.keys()
  const aligned = changed && originals?.size === session.blocks.length &&
    session.blocks.every((b) => ids?.next().value === b.id)
  session.structuralDirty = changed && !aligned && serialize(session.blocks) !== snapshot.text
  session.originals.clear()
  for (const block of session.blocks) {
    const original = aligned ? originals.get(block.id)! : block.raw
    session.originals.set(block.id, original)
    block.dirty = block.raw !== original
  }
}
