import { hideContextMenu, isContextMenuOpenFor, showContextMenu } from './contextMenu.ts'
import { showToast } from './feedback.ts'
import { iconSvg } from './icons.ts'
import { t } from './i18n.ts'
import { exportMermaidDiagram, type MermaidExportKind } from './mermaidExport.ts'

/** 图卡与实时面板共享导出交互。只有当前菜单可以开始导出，旧回执不能覆盖新按钮状态。 */
export function createMermaidExportButton(
  getCode: () => string,
  getWidth: () => number | undefined,
  run = exportMermaidDiagram,
) {
  const button = document.createElement('button')
  button.type = 'button'
  button.className = 'mermaid-export'
  button.innerHTML = iconSvg('fileOutput', 14)
  button.setAttribute('aria-label', t('mermaidExport'))
  button.dataset.tip = t('mermaidExport')
  let generation = 0

  function cancel() {
    generation++
    if (isContextMenuOpenFor(button)) hideContextMenu()
    button.disabled = false
  }

  async function execute(kind: MermaidExportKind, menu: number) {
    if (menu !== generation || button.disabled || !button.isConnected) return
    const ticket = ++generation
    const current = () => ticket === generation && button.isConnected
    button.disabled = true
    try {
      const status = await run(kind, getCode(), getWidth(), current, button)
      if (!current()) return
      if (status === 'copied') showToast(t('menuCopied'))
      if (status === 'saved') showToast(t('mermaidSaved'))
    } catch (err) {
      if (!current()) return
      console.error('[lector] mermaid export', err)
      showToast(t('mermaidExportFailed'))
    } finally {
      if (ticket === generation) button.disabled = false
    }
  }

  function toggle(event: MouseEvent) {
    event.stopPropagation()
    event.preventDefault()
    if (button.disabled || !button.isConnected) return
    if (isContextMenuOpenFor(button)) return cancel()
    const menu = ++generation
    const r = button.getBoundingClientRect()
    showContextMenu(
      [
        { label: t('mermaidCopyImage'), run: () => void execute('clipboard', menu) },
        { separatorBefore: true, label: t('mermaidSaveSvg'), run: () => void execute('svg', menu) },
        { label: t('mermaidSavePng'), run: () => void execute('png', menu) },
        { label: t('mermaidSaveJpeg'), run: () => void execute('jpeg', menu) },
      ],
      Math.round(r.left),
      Math.round(r.bottom + 6),
      button,
    )
  }

  button.addEventListener('click', toggle)
  return {
    button, cancel,
    destroy() {
      cancel()
      button.removeEventListener('click', toggle)
    },
  }
}
