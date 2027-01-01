/**
 * 块表、源码档和大文件档统一通过此接口读写正文。
 * 挂载与切档由文档生命周期负责，功能层只依赖当前承载提供的能力。
 */
import type { EditorView } from '@codemirror/view'
import type { DocumentVersion } from './documentSession.ts'
import type { SaveSnapshot } from './saveSnapshot.ts'
import type { BlockView } from '@lector/core'
import type { FindMatch, FindOptions, LineSource } from './findMatch.ts'

export type SurfaceKind = 'blocks' | 'source' | 'large'

export interface BlockFindHost {
  kind: 'blocks'
  getBlocks(): readonly BlockView[]
  replaceAll(from: string, to: string, opts: FindOptions): void
  scrollTo(id: string): void
}

/** 整篇 CM 使用文档偏移定位，只提供查找和导航。 */
export interface SourceFindHost {
  kind: 'source'
  getDoc(): LineSource
  reveal(hits: FindMatch[], current: number, scroll?: boolean): void
  clear(): void
}

export type FindHost = BlockFindHost | SourceFindHost

export interface DocumentSurface {
  readonly kind: SurfaceKind
  /** 当前正文，统计 / 复制全文用（allRawText 的现行口径，源码档是 CM 的 LF 文本）。 */
  text(): string
  /** 存盘与恢复草稿要写的正文。没改过必须是磁盘原文（字节级一致）。不得有副作用。 */
  saveText(): string
  isDirty(): boolean
  captureSave(version: DocumentVersion): SaveSnapshot
  /** 存盘成功后换基线。 */
  markSaved(snapshot: SaveSnapshot): void
  /** 整篇 CM 的视图；块档为 null。 */
  wholeView(): EditorView | null
  /** 正文滚动容器。 */
  scroller(): HTMLElement | null
  insertAtCaret(md: string): void
  /** 菜单粘贴异步读剪贴板，只能替换发起时的选区。 */
  capturePaste(): ((text: string) => void) | null
  /** 按文档顺序替换第一处字面量命中。空目标或未命中返回 false。 */
  replaceText(find: string, replacement: string): boolean
  /** 查找栏的接入参数；整篇 CM 还没挂上时返回 null。 */
  findTarget(): FindHost | null
  /** 整篇 CM 自己的撤销历史还有就撤一步并返回 true；块档看聚焦块的 CM。 */
  undoHistory(): boolean
  /** 承载自己的重做历史还有就放一步并返回 true；没有可重做的返回 false。 */
  redoHistory(): boolean
  /** 切档撤销的落点：把整篇换成 raw。大文件档不支持，返回 false。 */
  restoreWhole(raw: string): boolean
}
