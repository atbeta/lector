import { tablePositionAt } from './tableEditor.ts'
import { taskAt } from './documentMenuTarget.ts'
import type { DocumentEditor } from './documentEditor.ts'
import type { DocumentMenus } from './documentMenus.ts'
import { classifyHref, openHref, shouldHandleLinkClick, shouldOpenHref } from './linkOpen.ts'

type ClickEditor = Pick<DocumentEditor, 'getSession' | 'getViewMode' | 'operations' | 'focusBlock' | 'defocus'>

/** 块把手、链接、任务和正文共用一次点击。只有普通正文点击才会切换聚焦块。 */
export function createDocumentClickHandler(editor: ClickEditor, menus: Pick<DocumentMenus, 'openBlockMenu'>) {
  return (event: MouseEvent) => {
    const target = event.target
    if (!(target instanceof Element)) return
    // 「新建」可能在点击冒泡到正文前已换掉空态。旧按钮的点击不能让新段落失焦。
    if (event.currentTarget instanceof Element && !event.currentTarget.contains(target)) return
    const handle = target.closest<HTMLElement>('.block-handle')
    if (handle) {
      event.preventDefault()
      const block = handle.closest<HTMLElement>('.block')
      if (block) {
        const rect = handle.getBoundingClientRect()
        menus.openBlockMenu(block, rect.right, rect.bottom)
      }
      return
    }

    const selection = window.getSelection()
    const selected = !!selection && !selection.isCollapsed && selection.toString().length > 0
    const mode = editor.getViewMode()
    const session = editor.getSession()
    const link = target.closest('a')
    // 必须先接管链接再判断选区，否则 WebView 会把整个窗口导航到目标地址。
    if (link && !link.closest('.cm-host') && shouldHandleLinkClick(selected)) {
      event.preventDefault()
      const href = link.getAttribute('href') ?? ''
      const kind = classifyHref(href)
      if (shouldOpenHref(kind, mode, event.metaKey || event.ctrlKey)) {
        void openHref(kind, href, session.source?.path ?? null, link.closest<HTMLElement>('.preview'))
        return
      }
    }

    const box = target.closest('li.task input[type=checkbox]')
    if (box?.closest('.preview')) {
      // 即使有选区也要阻止浏览器自行翻转，否则复选框与源码会不一致。
      event.preventDefault()
      const task = taskAt(box, session.blocks)
      if (task) editor.operations.toggleTaskItem(task.block, task.index, !task.checked)
      return
    }
    // 拖选后的 click 不能触发重画。CM 内部的点击由编辑面自己处理。
    if (selected || mode !== 'edit' || target.closest('.cm-editor')) return
    const el = target.closest<HTMLElement>('.block:not(.gap)')
    if (!el) {
      if (session.focusedId !== null) editor.defocus()
      return
    }
    const id = el.dataset.blockId
    const block = session.blocks.find(item => item.id === id)
    if (!block) return
    if (block.kind === 'table') {
      if (session.focusedId !== id) editor.operations.openTableForBlock(block, tablePositionAt(target))
    } else editor.focusBlock(block.id, { mode: 'coords', x: event.clientX, y: event.clientY })
  }
}
