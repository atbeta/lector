import { adjacentFocusableId, isFocusableBlock, type BlockView } from '@lector/core'
import { mountBlockEditor, type BlockEditorHost } from './blockEditor.ts'
import type { createBlockRenderer } from './blockRenderer.ts'
import type { CaretIntent } from './caretNavigation.ts'
import type { DocumentSession } from './documentSession.ts'

interface FocusHost extends BlockEditorHost {
  session: Pick<DocumentSession, 'blocks' | 'focusedId' | 'sessionId'>
  renderer: Pick<ReturnType<typeof createBlockRenderer>,
    'getElement' | 'findBlock' | 'paintBlock' | 'remember' | 'invalidateBlock' | 'forget'>
  blocksMounted(): boolean
  finalizeBlock(block: BlockView, refresh: boolean): void
  render(): Promise<void>
}

/** focusedId 是下一次绘制的目标。已挂载的 CM 必须始终跟自己的块一起保存和释放。 */
export function createFocusedBlock(host: FocusHost) {
  const { session, renderer, history, blocksMounted, finalizeBlock, render } = host
  let active: ReturnType<typeof mountBlockEditor> | null = null
  let pending: CaretIntent | undefined

  function unmount(keepHistory: boolean): void {
    pending = undefined
    if (!active) return
    const previous = active
    active = null
    // 同一帧 A → B → A 时，上一轮延迟预览还没画，缓存不能再声称 A 的 CM 仍在。
    renderer.invalidateBlock(previous.block.id)
    previous.destroy(keepHistory)
  }

  function release(keepHistory: boolean): void {
    session.focusedId = null
    unmount(keepHistory)
  }

  function mountFocused(el: HTMLElement, parent: HTMLElement, block: BlockView): void {
    if (!blocksMounted() || session.focusedId !== block.id || renderer.findBlock(block.id) !== block) return
    const intent = pending
    unmount(true)
    active = mountBlockEditor(el, parent, block, host, {
      adjacent(direction) {
        if (active?.block !== block || !blocksMounted() || renderer.findBlock(block.id) !== block) return
        const id = adjacentFocusableId(session.blocks, block.id, direction)
        return id ? renderer.findBlock(id) : undefined
      },
      navigate(target, intent) {
        focusBlock(target.id, intent)
        if (active?.block === target) renderer.getElement(target.id)?.scrollIntoView({ block: 'nearest' })
      },
    })
    active.focusOnMount(intent)
  }

  function finalizeFocused(): void {
    if (!active) return
    active.closeBubble()
    finalizeBlock(active.block, true)
  }

  /** 结算会同步通知订阅者。期间重开、切档或切块后，旧操作不能再释放新的编辑器。 */
  function finishSwitch(next?: BlockView): boolean {
    const { sessionId, focusedId } = session
    const previous = active
    finalizeFocused()
    if (sessionId !== session.sessionId || !blocksMounted()) return false
    if (active !== previous || session.focusedId !== focusedId) return false
    if (next && renderer.findBlock(next.id) !== next) return false
    unmount(true)
    session.focusedId = next?.id ?? null
    return true
  }

  function focusBlock(id: string, intent?: CaretIntent): void {
    if (!blocksMounted()) return
    if (session.focusedId === id) {
      if (intent && active) active.focus(intent)
      else if (intent) pending = intent
      return
    }
    const next = renderer.findBlock(id)
    if (!next || !isFocusableBlock(next)) return
    const prev = session.focusedId && renderer.findBlock(session.focusedId)
    if (!finishSwitch(next)) return
    // 结构编辑或首屏绘制期间块元素可能还不存在，等真正挂载时再消费定位请求。
    pending = intent
    renderer.paintBlock(next)
    // 先挂新编辑器，再恢复上一块可能很重的图片或图表预览。
    if (prev) requestAnimationFrame(() => {
      if (!blocksMounted() || session.focusedId === prev.id || renderer.findBlock(prev.id) !== prev) return
      renderer.paintBlock(prev)
    })
  }

  function defocus(): void {
    const prev = session.focusedId && renderer.findBlock(session.focusedId)
    if (!finishSwitch()) return
    if (prev) renderer.paintBlock(prev)
    else void render()
  }

  /** 外部替换正文后丢弃旧历史，保留聚焦目标供重画时重新挂载。 */
  function invalidate(id: string): void {
    if (active?.block.id === id) unmount(false)
    else {
      if (session.focusedId === id) pending = undefined
      history.forget(id)
    }
  }

  function forgetBlockViews(removed: readonly BlockView[]): void {
    for (const block of removed) {
      if (block.id === session.focusedId) session.focusedId = null
      invalidate(block.id)
      renderer.forget(block.id)
    }
  }

  function focusAfterStructuralEdit(id: string | null, intent?: CaretIntent): void {
    // 结构操作先交接焦点，记录历史后再统一通知和绘制，不发布中间状态。
    if (active) finalizeBlock(active.block, false)
    unmount(true)
    session.focusedId = id
    pending = intent
  }

  /** 保存时只更新绘制缓存，保留光标、选区和输入法组合。 */
  function preserveOnSave(): void {
    if (active) renderer.remember(active.block)
  }

  return {
    mountFocused, focusBlock, defocus, finalizeFocused, focusAfterStructuralEdit,
    forgetBlockViews, preserveOnSave, invalidate, release,
    refreshDiagram: () => active?.refreshDiagram(),
    getView: () => active?.view ?? null,
    undoHistory: () => active?.undoHistory() ?? false,
    redoHistory: () => active?.redoHistory() ?? false,
  }
}
