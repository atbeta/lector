import type { BlockView, SourceDocument } from '@lector/core'

/** 同路径重开也换会话。修订号只跟正文编辑走，切档、解析和状态栏刷新不算编辑。 */
export interface DocumentVersion {
  readonly sessionId: number
  readonly revision: number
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
  /** 块表相对磁盘有未对齐的结构差异。源码档独立判脏，不能覆盖这份记录。 */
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

/** 文件操作跨越异步边界，只保留值快照，不把正文、块表或可变会话交给文件层。 */
export interface FileState extends DocumentVersion {
  readonly baselineId: number
  readonly path: string | null
  readonly mtimeMs: number
  readonly dirty: boolean
  readonly saving: boolean
  readonly canRecover: boolean
}

type Baseline = Pick<FileState, 'sessionId' | 'baselineId'>

export function sameBaseline(a: Baseline, b: Baseline): boolean {
  return a.sessionId === b.sessionId && a.baselineId === b.baselineId
}

export function sameFileVersion(a: FileState, b: FileState): boolean {
  return sameBaseline(a, b) && a.revision === b.revision
}

export function fileState(session: DocumentSession, canRecover: boolean): FileState {
  const { sessionId, revision, baselineId, source, dirty, saving } = session
  return {
    sessionId, revision, baselineId, dirty, saving,
    path: source?.path ?? null,
    mtimeMs: source?.mtimeMs ?? 0,
    canRecover: source !== null && canRecover,
  }
}

/** 保留本地编辑时只推进磁盘基线。不能在写盘中途抢先采纳外部时间戳。 */
export function acceptDiskMtime(session: DocumentSession, mtimeMs: number): void {
  if (!session.source || session.saving) return
  session.source = { ...session.source, mtimeMs }
  session.baselineId++
}
