import { renderEmptyState, renderLoadingState } from './loadState.ts'
import { t } from './i18n.ts'

export interface FileChrome {
  elements: { contentEl: HTMLElement; fileNameEl: HTMLElement }
  setDocumentTitle(path: string): void
  setDocPresent(present: boolean): void
}

interface FileActions {
  onOpen(): Promise<void>
  onNew(): Promise<void>
  onOpenRecent(path: string): Promise<void>
  onClearRecent(): Promise<void>
  isSaving(): boolean
  onReload(): Promise<void>
  onKeep(mtimeMs: number): void
}

/** 外框只展示文件状态。打开、保存和冲突决策由文件控制器处理，正文由编辑器挂载。 */
export function createFileView(chrome: FileChrome, actions: FileActions) {
  const { contentEl, fileNameEl } = chrome.elements
  const { onOpen, onNew, onOpenRecent, onClearRecent } = actions
  const deps = { contentEl, fileNameEl, onOpen, onNew, onOpenRecent, onClearRecent }
  let externalBar: HTMLElement | null = null
  let externalMtimeMs = 0

  function hideExternalBar(): void {
    externalBar?.remove()
    externalBar = null
  }

  function showExternalChangeBar(mtimeMs: number): void {
    // 条已显示也更新基准：磁盘可能连变多次，「保留我的改动」采纳的必须是最新那次
    // 的 mtime，否则保存时会拿过期基准再撞一次冲突对话框。
    externalMtimeMs = externalBar ? Math.max(externalMtimeMs, mtimeMs) : mtimeMs
    if (externalBar) return
    const bar = document.createElement('div')
    bar.className = 'recover-bar'
    bar.setAttribute('role', 'alert')
    const text = document.createElement('span')
    text.className = 'recover-text'
    text.textContent = t('externalChangedDirty')
    const reload = document.createElement('button')
    reload.type = 'button'
    reload.className = 'btn btn-primary'
    reload.textContent = t('externalReload')
    reload.addEventListener('click', async () => {
      if (externalBar !== bar || actions.isSaving()) return
      // 成功重载由 prepareDocument 移除提示。取消、读取失败或输入变化时仍可保留本地内容。
      reload.disabled = true
      try {
        await actions.onReload()
      } finally {
        reload.disabled = false
      }
    })
    const keep = document.createElement('button')
    keep.type = 'button'
    keep.className = 'btn'
    keep.textContent = t('externalKeep')
    keep.addEventListener('click', () => {
      if (externalBar !== bar || actions.isSaving()) return
      // 采纳磁盘的 mtime 作为新基准：等于告诉保存流程「这个磁盘版本我知道」，
      // 于是保存会覆盖它而不是再弹一次冲突确认——用户刚做过这个选择。
      actions.onKeep(externalMtimeMs)
      hideExternalBar()
    })
    bar.append(text, reload, keep)
    document.body.appendChild(bar)
    externalBar = bar
  }

  function showLoading(): void {
    chrome.setDocPresent(false)
    renderLoadingState(deps)
  }

  function showEmpty(recentFiles: string[]): void {
    chrome.setDocPresent(false)
    renderEmptyState({ ...deps, recentFiles })
  }

  function prepareDocument(): void {
    hideExternalBar()
    document.documentElement.classList.remove('is-empty', 'is-loading')
    chrome.setDocPresent(true)
  }

  /** 只有文档身份变更才通知菜单和标题栏，刷新最近列表或原地保存不重复通知。 */
  function documentChanged(path: string | null): void {
    if (path !== null) chrome.setDocumentTitle(path)
    window.dispatchEvent(new Event('lector:doc-changed'))
  }

  return { showLoading, showEmpty, prepareDocument, documentChanged, showExternalChangeBar, hideExternalBar }
}
