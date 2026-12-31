import type { ContextMenuItem } from './contextMenu.ts'
import type { DocumentEditor } from './documentEditor.ts'
import type { DocumentMenuTarget } from './documentMenuTarget.ts'
import type { ViewMode } from './viewMode.ts'

/** 阅读档只允许勾选任务。表单编辑不改变正文，仍由控件自己的只读状态决定。 */
export function menuAllowed(item: ContextMenuItem, mode: ViewMode): boolean {
  return mode !== 'read' || item.mutates !== true
}

/** 菜单展示和执行时分别检查权限。原始菜单项也可能被其他入口复用，不在原数组上改写。 */
export function protectMenu(
  items: ContextMenuItem[], mode: () => ViewMode, current: () => boolean,
): ContextMenuItem[] {
  const initial = mode()
  return items.filter(item => menuAllowed(item, initial)).map((item, i) => {
    const result = { ...item }
    if (!i && item.separatorBefore) result.separatorBefore = false
    const run = item.run
    if (run) result.run = () => {
      if (!item.disabled && current() && menuAllowed(item, mode())) run()
    }
    return result
  })
}

/** 重开文件可复用路径和块 id。剪切等异步操作完成后，也要复核原块对象和原文。 */
export function captureMenuTarget(
  target: DocumentMenuTarget, editor: Pick<DocumentEditor, 'getSession' | 'getViewMode'>,
): () => boolean {
  if (target.kind === 'field') return () => target.element.isConnected
  if (target.kind === 'copySelection') return () => true
  const session = editor.getSession()
  const { sessionId } = session
  const path = session.source?.path
  const mode = editor.getViewMode()
  const block = 'block' in target ? target.block : null
  const raw = block?.raw
  return () => {
    const now = editor.getSession()
    if (sessionId !== now.sessionId || path !== now.source?.path) return false
    if (target.kind === 'titlebar') return true
    if (mode !== editor.getViewMode()) return false
    if ('element' in target && !target.element.isConnected) return false
    return !block || (block.raw === raw && now.blocks.includes(block))
  }
}
