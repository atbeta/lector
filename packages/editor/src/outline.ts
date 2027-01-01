import type { BlockView } from '@lector/core'
import type { Sidebar } from './sidebar.ts'
import { getLocale, t } from './i18n.ts'
import { presentEmojiShortcodes } from './emojiShortcode.ts'
import { outlineSnapshot, type OutlineHeading } from './outlineModel.ts'
import { createOutlinePreferences } from './outlinePreferences.ts'
import { renderOutlineTree, showOutlineMessage } from './outlineTree.ts'
import { createOutlineActive } from './outlineActive.ts'
import { jumpToHeading, type HeadingLocation } from './outlineNavigation.ts'
import { createOutlineScroll } from './outlineScroll.ts'

interface OutlineDeps extends HeadingLocation {
  sidebar: Pick<Sidebar, 'body' | 'isOpen' | 'toggle'>
  getBlocks(): readonly BlockView[]
  isLargeDocument(): boolean
  isSourceDocument(): boolean
}

function mountOutline(host: OutlineDeps, headings: OutlineHeading[], prefs: ReturnType<typeof createOutlinePreferences>) {
  const tree = renderOutlineTree(host.sidebar.body, headings, {
    isCollapsed: prefs.isCollapsed,
    toggle(key) {
      prefs.toggle(key)
      tree.syncCollapsed(key)
    },
    jump(id) {
      if (jumpToHeading(host, id)) activate(id)
    },
  })
  const activate = createOutlineActive(tree.rows, keys => {
    for (const key of prefs.expand(keys)) tree.syncCollapsed(key)
  })
  const scroll = createOutlineScroll(host, headings, activate)
  return {
    scroll,
    dispose() {
      scroll.dispose()
      tree.dispose()
    },
  }
}

export function createOutline(host: OutlineDeps) {
  const { sidebar } = host
  const prefs = createOutlinePreferences()
  let mounted: ReturnType<typeof mountOutline> | undefined
  let signature: string | undefined
  let frame: number | undefined

  function cancelRefresh(): void {
    if (frame !== undefined) cancelAnimationFrame(frame)
    frame = undefined
  }

  function renderOutline(): void {
    cancelRefresh()
    if (!sidebar.isOpen()) return
    // 两种整篇 CM 都没有标题块，切档要更新提示，不能扫描旧块表。
    const unavailable = host.isLargeDocument() ? 'outlineLargeUnavailable'
      : host.isSourceDocument() ? 'outlineSourceUnavailable' : null
    const snapshot = unavailable ? null : outlineSnapshot(host.getBlocks(), presentEmojiShortcodes)
    const next = getLocale() + ':' + (snapshot?.signature ?? unavailable)
    if (next === signature) {
      // 正文重排不一定改变标题文字或总高度。保留行和焦点，只更新位置。
      mounted?.scroll.refresh()
      return
    }
    mounted?.dispose()
    mounted = undefined
    signature = next
    if (!snapshot?.headings.length) {
      showOutlineMessage(sidebar.body, t(unavailable ?? 'outlineEmpty'))
      return
    }
    mounted = mountOutline(host, snapshot.headings, prefs)
    mounted.scroll.update()
  }

  function refresh(): void {
    if (frame === undefined && sidebar.isOpen()) {
      frame = requestAnimationFrame(() => {
        frame = undefined
        renderOutline()
      })
    }
  }

  function updateActiveHeading(): void {
    if (sidebar.isOpen()) mounted?.scroll.update()
  }

  function unmount(): void {
    cancelRefresh()
    mounted?.dispose()
    mounted = undefined
    signature = undefined
  }

  function syncVisibility(): void {
    if (sidebar.isOpen()) renderOutline()
    else unmount() // 收起动画期间保留静态 DOM，停止监听和测量。
  }

  function toggleOutline(): void {
    sidebar.toggle()
    syncVisibility()
  }

  function reset(): void {
    unmount()
    sidebar.body.replaceChildren()
  }

  return { readCollapsedPref: prefs.read, renderOutline, updateActiveHeading, toggleOutline, syncVisibility, refresh, reset }
}
