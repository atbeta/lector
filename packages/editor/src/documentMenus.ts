import { showContextMenu, hideContextMenu, isContextMenuOpenFor, type ContextMenuItem } from './contextMenu.ts'
import { createMenuCommands, selectAllText, type MenuCommandHost } from './documentMenuCommands.ts'
import { documentMenuItems, fileMenuItems } from './documentMenuItems.ts'
import { blockMenuTarget, documentMenuTarget, type DocumentMenuTarget } from './documentMenuTarget.ts'
import type { DocumentEditor } from './documentEditor.ts'
import type { FileController } from './fileController.ts'
import { captureMenuTarget, protectMenu } from './menuPolicy.ts'
import { getSettings } from './settings.ts'

interface MenuHost extends MenuCommandHost {
  editor: MenuCommandHost['editor'] & Pick<DocumentEditor, 'getViewMode'>
  files: MenuCommandHost['files'] & Pick<FileController, 'currentDiskPath' | 'openWithLabel'>
  imageMenuItems(img: HTMLImageElement): ContextMenuItem[]
}

/** 右键、块把手和文件按钮共用同一条菜单生成与执行路径。 */
export function createDocumentMenus(host: MenuHost) {
  const { editor, contentEl, files } = host

  function open(target: DocumentMenuTarget, x: number, y: number, anchor?: HTMLElement): boolean {
    const current = captureMenuTarget(target, editor)
    const commands = createMenuCommands(host, current)
    const keep = getSettings().preserveSoftBreaksReading
    let items: ContextMenuItem[]
    if (target.kind === 'titlebar') {
      const path = files.currentDiskPath()
      items = path ? fileMenuItems(path, files.openWithLabel(), !!editor.getSession().source, keep, commands) : []
    } else if (target.kind === 'image') {
      items = host.imageMenuItems(target.element)
    } else {
      items = documentMenuItems(target, commands, keep)
    }
    const allowed = protectMenu(items, editor.getViewMode, current)
    showContextMenu(allowed, x, y, anchor)
    return allowed.length > 0
  }

  function openBlockMenu(el: HTMLElement, x: number, y: number): boolean {
    const session = editor.getSession()
    const target = session.source && blockMenuTarget(el, contentEl, session.blocks)
    return !!target && open(target, x, y)
  }

  function openFileMenu(anchor: HTMLElement): void {
    if (isContextMenuOpenFor(anchor)) return hideContextMenu()
    const r = anchor.getBoundingClientRect()
    open({ kind: 'titlebar' }, Math.round(r.left), Math.round(r.bottom + 6), anchor)
  }

  function onContextMenu(event: MouseEvent): void {
    // 非交互区域也要拦住 WebView 的刷新和检查菜单。
    event.preventDefault()
    if (!(event.target instanceof Element)) return hideContextMenu()
    const target = documentMenuTarget(event.target, contentEl, editor.getSession())
    open(target, event.clientX, event.clientY)
  }

  return { onContextMenu, openBlockMenu, selectAllText: () => selectAllText(contentEl), openFileMenu }
}

export type DocumentMenus = ReturnType<typeof createDocumentMenus>
