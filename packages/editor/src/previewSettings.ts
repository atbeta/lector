import type { PreviewSettings } from './blockPaint.ts'
import { getSettings, notify } from './settings.ts'
import { mermaidRenderSignature } from './mermaid.ts'
import { setMarkHighlight, setMathEnabled } from './mdastHtml.ts'
import { setEmojiShortcodes } from './emojiShortcode.ts'

export function previewSettings(): PreviewSettings {
  const { markHighlight, math, emojiShortcodes } = getSettings()
  return { markHighlight, math, emojiShortcodes, mermaid: mermaidRenderSignature() }
}

/** 每个窗口只装配一次。渲染开关和缓存使用同一份快照，避免入口另记一套状态。 */
export function bindPreviewSettings(refresh: (settings: PreviewSettings) => void): () => void {
  let current = previewSettings()
  let timer: number | undefined

  function applySyntax(s: PreviewSettings) {
    setMarkHighlight(s.markHighlight)
    setMathEnabled(s.math)
    setEmojiShortcodes(s.emojiShortcodes)
  }

  applySyntax(current)
  const off = notify(() => {
    const next = previewSettings()
    const syntaxChanged = next.markHighlight !== current.markHighlight || next.math !== current.math ||
      next.emojiShortcodes !== current.emojiShortcodes
    // 用户可能正在输入图表配置。只延迟图表，切换行内语法要当场生效。
    if (syntaxChanged) {
      current = { ...next, mermaid: current.mermaid }
      applySyntax(current)
      refresh(current)
    }
    window.clearTimeout(timer)
    if (next.mermaid !== current.mermaid) {
      timer = window.setTimeout(() => {
        current = next
        refresh(current)
      }, 250)
    }
  })
  return () => {
    off()
    window.clearTimeout(timer)
  }
}
