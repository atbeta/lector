import type { FindHost } from './documentSurface.ts'
import { showToast } from './feedback.ts'
import { createFindHighlights } from './findHighlight.ts'
import { findCursor, type FindStep } from './findNavigation.ts'
import { mountFindPanel } from './findPanel.ts'
import { replaceAllMatches } from './findReplace.ts'
import { collectFindResults, type FindResults } from './findResults.ts'
import { t } from './i18n.ts'
import { createInteractionLifetime } from './interactionLifecycle.ts'

export { escapeRegExp } from './findMatch.ts'

interface ActiveFind {
  root: HTMLElement
  focus(): void
  close(): void
  refresh(): void
  paintBlock(block: HTMLElement): void
}

// 每个窗口只有一条查找栏。换档、解析收尾和补绘只能操作自己正文的实例。
let active: ActiveFind | null = null

export function closeFindBar(root?: HTMLElement) {
  if (!root || active?.root === root) active?.close()
}

export function refreshFindBar(root?: HTMLElement) {
  if (!root || active?.root === root) active?.refresh()
}

export function paintFindBlock(root: HTMLElement, block: HTMLElement) {
  if (active?.root === root) active.paintBlock(block)
}

export function findBar(
  host: FindHost,
  root = document.getElementById('content')!,
  onContentChange?: (listener: () => void) => () => void,
) {
  if (active?.root === root) return active.focus()
  closeFindBar()

  const lifetime = createInteractionLifetime()
  const { own, signal, dispose } = lifetime
  const highlights = createFindHighlights(root, host)
  let results: FindResults | null = null
  let cursor = 0
  let timer: number | undefined

  function cancel() {
    window.clearTimeout(timer)
    timer = undefined
  }

  function update(scroll: boolean, step: FindStep = 0) {
    if (signal.aborted) return
    cancel()
    results ??= collectFindResults(host, panel.query(), panel.opts)
    cursor = findCursor(cursor, results.total, step)
    panel.render(results, cursor)
    highlights.sync(results, cursor, scroll)
  }

  function refresh() {
    results = null
    update(false)
  }

  // 整篇源码停键后才查。正文通知可能来自 CM 更新栈，不在其中再次 dispatch。
  function schedule(scroll: boolean) {
    results = null
    cancel()
    timer = window.setTimeout(() => update(scroll), 120)
  }

  const panel = mountFindPanel(lifetime, {
    canReplace: host.kind === 'blocks',
    change(defer) {
      cursor = 0
      results = null
      if (defer && host.kind === 'source' && panel.query()) schedule(true)
      else update(true)
    },
    move: step => update(true, step),
    replace(to) {
      const outcome = replaceAllMatches(host, panel.query(), to, panel.opts)
      if (signal.aborted) return
      if (outcome === 'pending') showToast(t('findReplacePending'))
      refresh()
    },
    close: dispose,
  })

  active = { root, focus: panel.focus, close: dispose, refresh, paintBlock: highlights.paintBlock }
  own(() => {
    if (active?.close === dispose) active = null
    cancel()
    highlights.clear()
  })
  if (onContentChange) own(onContentChange(() => {
    if (panel.query()) schedule(false)
  }))
  window.addEventListener('pagehide', event => {
    if (!event.persisted) dispose()
  }, { signal })
  update(false)
  panel.focus()
}
