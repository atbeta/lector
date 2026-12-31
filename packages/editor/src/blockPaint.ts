import type { BlockView, EditorSettings } from '@lector/core'

/** 只收进会改变预览 DOM 的设置。字号、软换行和代码行号由 CSS 负责。 */
export type PreviewSettings = Readonly<
  Pick<EditorSettings, 'markHighlight' | 'math' | 'emojiShortcodes'> & { mermaid: string }
>

export interface BlockPaint {
  raw: string
  kind: string
  surface: 'cm' | 'preview'
  settings: PreviewSettings
}

/** 阅读和编辑档共用未聚焦的预览，只有聚焦块挂 CM。 */
export function blockPaintSurface(focused: boolean): BlockPaint['surface'] {
  return focused ? 'cm' : 'preview'
}

/**
 * 常见路径只比引用。设置变化时才查可能受影响的原文，允许多画，不能漏画。
 * 短代码的冒号可能由实体解码而来。图表配置只影响 Mermaid 的 SVG。
 */
export function sameBlockPaint(prev: BlockPaint | undefined, next: BlockPaint): boolean {
  if (!prev || prev.raw !== next.raw || prev.kind !== next.kind || prev.surface !== next.surface) return false
  const { raw, kind, settings } = next
  const before = prev.settings
  if (before === settings || next.surface === 'cm' || kind === 'pending') return true
  if (kind === 'code' && before.mermaid !== settings.mermaid && /mermaid/i.test(raw)) return false
  if (before.markHighlight !== settings.markHighlight && (raw.includes('==') || /<mark>/i.test(raw))) return false
  if (before.math !== settings.math && raw.includes('$')) return false
  if (before.emojiShortcodes !== settings.emojiShortcodes && (raw.includes(':') || raw.includes('&'))) return false
  return true
}

/** 屏内绘制、屏外占位、保存后保留聚焦块都从这里取得同一份绘制判据。 */
export function createBlockPaintCache(focusedId: () => string | null, initial: PreviewSettings) {
  const painted = new Map<string, BlockPaint>()
  let settings = initial

  function snapshot(block: BlockView): BlockPaint {
    return {
      raw: block.raw,
      kind: block.kind,
      surface: blockPaintSurface(focusedId() === block.id),
      settings,
    }
  }

  return {
    configure(next: PreviewSettings) {
      const diagramsChanged = settings.mermaid !== next.mermaid
      settings = next
      return diagramsChanged
    },
    isCurrent(block: BlockView): boolean {
      const prev = painted.get(block.id)
      if (!prev || !sameBlockPaint(prev, snapshot(block))) return false
      // 本次设置与这个块无关，下次直接按引用命中，不必反复扫描原文。
      prev.settings = settings
      return true
    },
    remember(block: BlockView) {
      const paint = snapshot(block)
      painted.set(block.id, paint)
      return paint
    },
    // 同一块可能在异步结果返回前重画过，旧回调不能再让新预览失效。
    owns: (id: string, paint: BlockPaint) => painted.get(id) === paint,
    has: (id: string) => painted.has(id),
    delete: (id: string) => painted.delete(id),
    clear: () => painted.clear(),
  }
}

export type BlockPaintCache = ReturnType<typeof createBlockPaintCache>
