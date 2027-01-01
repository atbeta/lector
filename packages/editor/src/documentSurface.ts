/**
 * 正文的三种承载，一张统一的脸。
 *
 * 文档正文可以住在三处：块表（session.blocks）、源码档的整篇 CM
 * （sourceDocument.ts）、大文件档的整篇裸 CM（largeDocument.ts）。
 * 0.39.x 那批 bug（脏标记不翻、查找不高亮、草稿过期、图片写丢）全是同一类：
 * 某个功能忘了其中一个承载。于是所有「读/写正文」的功能操作都收敛到
 * 这个接口——新功能要在这里多一个方法时，三个承载必须各自给出实现，
 * 漏一个就是编译错，而不是又一颗静默的雷。
 *
 * 状态机的进出（ensureSourceView / commitSourceView / render 的早退、
 * 解析暂停、挂载守卫）不归它管：那些本来就只跟某一个承载的生命周期说话。
 */

import type { EditorView } from '@codemirror/view'
import { undo as cmUndo, redo as cmRedo, undoDepth, redoDepth } from '@codemirror/commands'
import type { DocumentVersion, SaveSnapshot } from './documentSession.ts'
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
  /** 纯文本替换第一处命中；没命中返回 false。 */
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

/** 整篇 CM 两个承载各自不同的部分；其余操作由工厂写一遍共用。 */
export interface WholeDocumentSurfaceDeps {
  kind: 'source' | 'large'
  view(): EditorView | null
  text(): string
  saveText(): string
  isDirty(): boolean
  markSaved(snapshot: SaveSnapshot): void
  /** 查找高亮的落地，两个承载各有一份实现。 */
  revealFind(hits: FindMatch[], current: number, scroll?: boolean): void
  clearFind(): void
  /** 切档撤销的落点：源码档 replaceAll，大文件档恒 false。 */
  restoreWhole(raw: string): boolean
}

/** 整篇 CM 自己滚动。卸载时解除订阅，旧容器不得再为下一份文档记录位置。 */
export function bindDocumentScroll(view: EditorView, onScroll: () => void): () => void {
  const scroller = view.scrollDOM
  scroller.addEventListener('scroll', onScroll, { passive: true })
  return () => scroller.removeEventListener('scroll', onScroll)
}

// 块内与整篇 CM 共用输入路径，统一走事务，以便正文监听器与撤销链同时生效。
export function insertIntoView(view: EditorView, text: string, scrollIntoView: boolean): void {
  const pos = view.state.selection.main.head
  const insert = view.state.toText(text)
  view.dispatch({
    changes: { from: pos, insert },
    selection: { anchor: pos + insert.length },
    scrollIntoView,
  })
}

export function captureViewPaste(getView: () => EditorView | null): ((text: string) => void) | null {
  const view = getView()
  if (!view) return null
  const { doc, selection } = view.state
  return text => {
    if (!text || getView() !== view || view.state.doc !== doc || !view.state.selection.eq(selection)) return
    const { from, to } = selection.main
    // 剪贴板可能带 CRLF，光标偏移按 CM 实际插入的长度计算。
    const insert = view.state.toText(text)
    view.dispatch({
      changes: { from, to, insert },
      selection: { anchor: from + insert.length },
      userEvent: 'input.paste',
    })
  }
}

export function replaceInView(view: EditorView, find: string, replacement: string): boolean {
  const at = view.state.doc.toString().indexOf(find)
  if (at < 0) return false
  if (find !== replacement) view.dispatch({ changes: { from: at, to: at + find.length, insert: replacement } })
  return true
}

/**
 * 源码档与大文件档是同一种东西——正文区只有一个整篇 CodeMirror。
 * 插入、替换、查找接入、滚动容器、撤销历史在这里只写一遍；
 * 两个承载各自不同的（正文口径、判脏、基线、换正文）由 deps 传入。
 */
export function createWholeDocumentSurface(deps: WholeDocumentSurfaceDeps): DocumentSurface {
  return {
    kind: deps.kind,
    text: () => deps.text(),
    saveText: () => deps.saveText(),
    isDirty: () => deps.isDirty(),
    captureSave: (version) => ({ ...version, text: deps.saveText() }),
    markSaved: (snapshot) => deps.markSaved(snapshot),
    wholeView: () => deps.view(),
    scroller: () => deps.view()?.scrollDOM ?? null,
    capturePaste: () => captureViewPaste(deps.view),
    insertAtCaret: (md) => {
      const view = deps.view()
      if (view) insertIntoView(view, md, true)
    },
    replaceText: (find, replacement) => {
      const view = deps.view()
      return !!view && replaceInView(view, find, replacement)
    },
    findTarget: () => {
      const view = deps.view()
      if (!view) return null
      return {
        kind: 'source',
        getDoc: () => view.state.doc,
        reveal(hits, current, scroll) {
          if (deps.view() === view) deps.revealFind(hits, current, scroll)
        },
        clear() {
          if (deps.view() === view) deps.clearFind()
        },
      }
    },
    // CM 自己的历史还有就先走它；见底了才轮到块级操作 / 切档快照。
    undoHistory: () => {
      const view = deps.view()
      return !!view && undoDepth(view.state) > 0 && cmUndo(view)
    },
    // 重做同一张脸：CM 重做栈里有东西才轮得到它（兜底重做在更外层先问）。
    redoHistory: () => {
      const view = deps.view()
      return !!view && redoDepth(view.state) > 0 && cmRedo(view)
    },
    restoreWhole: (raw) => deps.restoreWhole(raw),
  }
}
