import type { DocumentEditor } from './documentEditor.ts'
import { t, viewLabel } from './i18n.ts'
import { getSettings } from './settings.ts'
import { saveStateText, statusSummary } from './statusSummary.ts'

type StatusHost = Pick<DocumentEditor, 'getSession' | 'getViewMode' | 'isLarge' | 'getLargeInfo' | 'sourcePlainText'>

export interface StatusActions {
  onSaveNow?(): void
  onBackToRead?(): void
  onZoomReset?(): void
}

export function createEditorStatus(host: StatusHost, signal: AbortSignal) {
  const left = document.getElementById('status-left')!
  const right = document.getElementById('status-right')!
  let actions: StatusActions | undefined
  let timer: number | undefined
  signal.addEventListener('abort', () => {
    window.clearTimeout(timer)
    actions = undefined
  }, { once: true })

  function renderStatus() {
    if (signal.aborted) return
    window.clearTimeout(timer)
    timer = undefined
    const session = host.getSession()
    const { sessionId, source, blocks, dirty } = session
    if (!source) {
      left.replaceChildren()
      right.replaceChildren()
      return
    }
    const path = source.path
    const mode = host.getViewMode()
    const large = host.isLarge()

    // 没有可执行动作时只显示读数。状态行延迟更新，旧按钮不能在重开后操作新文档。
    function item(text: string, strong = false, title?: string, run?: () => void) {
      const el = document.createElement(run ? 'button' : 'span')
      el.className = 'status-item'
      if (strong) el.dataset.strong = 'true'
      el.textContent = text + ' '
      if (run && el instanceof HTMLButtonElement) {
        el.type = 'button'
        el.classList.add('status-item-action')
        el.title = title ?? ''
        el.addEventListener('click', () => {
          if (signal.aborted || !el.isConnected) return
          const now = host.getSession()
          if (now.sessionId === sessionId && now.source?.path === path) run()
        })
      }
      return el
    }

    const { visible, tip } = statusSummary(blocks, large, host, mode === 'read')
    const items = visible.map(text => item(text))
    if (tip && items[0]) items[0].dataset.tip = tip
    if (!large && mode !== 'read') items.push(item(viewLabel(mode), true, t('statusBackToRead'), actions?.onBackToRead))
    const save = dirty && actions?.onSaveNow ? () => {
      if (host.getSession().dirty) actions?.onSaveNow?.()
    } : undefined
    items.push(item(saveStateText(session), dirty, t('statusSaveNow'), save))
    right.replaceChildren(...items)
    left.replaceChildren(item(getSettings().uiZoom + '%', false, t('statusZoomReset'), actions?.onZoomReset))
  }

  /** 输入期间合并统计，切档、换语言、缩放等立即刷新并取消排队的读数。 */
  function scheduleRenderStatus() {
    if (signal.aborted) return
    window.clearTimeout(timer)
    timer = window.setTimeout(renderStatus, 160)
  }

  function setStatusActions(next: StatusActions) {
    if (signal.aborted) return () => {}
    actions = next
    renderStatus()
    return () => {
      if (actions !== next) return
      actions = undefined
      renderStatus()
    }
  }

  return { setStatusActions, renderStatus, scheduleRenderStatus }
}
