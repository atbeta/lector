import type { BlockView } from '@lector/core'
import { isImageMime, safeDropName } from './imageInsert.ts'
import { detectEnv, listenShell } from '@lector/shell-web'
import { t } from './i18n.ts'
import { createInteractionLifetime } from './interactionLifecycle.ts'
import type { ImageInsertRef, createImageWriteback } from './imageWriteback.ts'

/** 拖放提示图标：落进托盘的箭头，通用「放到这里」隐喻。 */
const DROP_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v12"/><path d="m7 10 5 5 5-5"/><path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2"/></svg>'

export function bindImageTransfer({
  getBlocks,
  insertFiles,
}: {
  getBlocks(): readonly BlockView[]
  insertFiles: ReturnType<typeof createImageWriteback>['insertFiles']
}): () => void {
  const lifetime = createInteractionLifetime()
  const { signal } = lifetime
  lifetime.own(hideDropOverlay)

  function imageFilesFromList(list: FileList | DataTransferItemList | undefined | null): File[] {
    if (!list) return []
    const out: File[] = []
    for (const item of list) {
      if (item instanceof File) {
        if (isImageMime(item.type) || safeDropName(item.name)) out.push(item)
        continue
      }
      if (item.kind === 'file' && isImageMime(item.type)) {
        const f = item.getAsFile()
        if (f) out.push(f)
      }
    }
    return out
  }

  window.addEventListener(
    'paste',
    (e) => {
      const files = imageFilesFromList(e.clipboardData?.items)
      if (files.length === 0) return
      e.preventDefault()
      void insertFiles(files, { type: 'caret' }, true)
    },
    { capture: true, signal },
  )

  // 拖放反馈：没给一个「松手就落这」的提示，用户会以为没拖中。
  // 全窗 overlay：图标 + 一行文案，按拖的东西区分（图片=插入，文档=打开）；
  // 空态拖图片时文案与松手后的结果一致（请先打开文件），不亮一个会失败的承诺。
  let dropOverlayEl: HTMLElement | null = null

  /** overlay 的文案：每次悬停事件都重算——空态/文档切换就发生在两次拖放之间。 */
  function dropOverlayText(kind: 'image' | 'doc'): string {
    if (kind === 'doc') return t('dropOpenDoc')
    if (document.documentElement.classList.contains('is-empty')) return t('dropImageNeedFile')
    return t('dropInsertImage')
  }

  function showDropOverlay(text: string): void {
    if (dropOverlayEl) {
      const label = dropOverlayEl.querySelector('.drop-overlay-text')
      if (label && label.textContent !== text) label.textContent = text
      return
    }
    const el = document.createElement('div')
    el.className = 'drop-overlay'
    el.innerHTML = DROP_ICON
    const label = document.createElement('span')
    label.className = 'drop-overlay-text'
    label.textContent = text
    el.appendChild(label)
    document.body.appendChild(el)
    dropOverlayEl = el
  }
  function hideDropOverlay(): void {
    dropOverlayEl?.remove()
    dropOverlayEl = null
  }

  function dropTarget(x: number, y: number): ImageInsertRef {
    const el = document.elementFromPoint(x, y)
    const blockId = el?.closest<HTMLElement>('.block:not(.gap)')?.dataset.blockId
    return blockId && getBlocks().some(b => b.id === blockId) ? { type: 'afterBlock', blockId } : { type: 'caret' }
  }

  if (detectEnv() === 'shell') {
    // 壳内走原生通道：文件拖放被 wry 的原生处理器接管，HTML5 drop 不会来。
    // 壳分发（lib.rs RunEvent::WindowEvent）：md/txt 由壳直接开窗（不经过这里），
    // 图片带逻辑坐标 emit 过来；悬停时按内容类型亮不同提示。
    lifetime.subscribe<'image' | 'doc' | 'other' | 'none'>(
      handle => listenShell('lector:drag-hover', handle),
      kind => {
        if (kind === 'image' || kind === 'doc') showDropOverlay(dropOverlayText(kind))
        else hideDropOverlay()
      },
    )
    lifetime.subscribe<{ paths: string[]; x: number; y: number }>(
      handle => listenShell('lector:drop-files', handle),
      ({ paths, x, y }) => {
        hideDropOverlay()
        if (paths.length === 0) return
        void insertFiles(paths, dropTarget(x, y))
      },
    )
    return lifetime.dispose
  }

  // 浏览器 dev（无壳）：HTML5 通道。打包壳里不存在这条路径。
  window.addEventListener('dragover', (e) => {
    const hasImage = imageFilesFromList(e.dataTransfer?.files).length > 0
    if (hasImage) {
      e.preventDefault()
      showDropOverlay(dropOverlayText('image'))
    }
  }, { signal })

  window.addEventListener('dragleave', (e) => {
    // 离开窗口 / 进入子元素才算结束；用 relatedTarget 判是否还在文档内
    const related = e.relatedTarget as Node | null
    if (!related || !document.body.contains(related)) hideDropOverlay()
  }, { signal })

  window.addEventListener('drop', (e) => {
    hideDropOverlay()
    const files = imageFilesFromList(e.dataTransfer?.files)
    if (files.length === 0) return
    e.preventDefault()
    void insertFiles(files, dropTarget(e.clientX, e.clientY))
  }, { signal })
  return lifetime.dispose
}
