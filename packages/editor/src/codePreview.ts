import { createCodeToolbar } from './codeToolbar.ts'
import { createMermaidPreview } from './mermaidPreview.ts'
import { createMermaidTasks, type MermaidTasks } from './mermaidTasks.ts'
import type { ViewMode } from './viewMode.ts'

interface CodeCard {
  resume(): void
  pause(): void
  destroy(): void
}

function decorateCodeBlock(preview: HTMLElement, getViewMode: () => ViewMode, tasks: MermaidTasks): CodeCard | undefined {
  const code = preview.querySelector('pre code')
  const pre = code?.parentElement
  if (!code || !pre || pre.closest('.code-card')) return
  const lang = (code.className.match(/language-([\w+#-]+)/)?.[1] ?? '').toLowerCase()
  // 普通代码只在点击时读取，避免给长代码另存一份正文。图表替换 pre 前先取出源码。
  const source = lang === 'mermaid' ? code.textContent ?? '' : null
  const chart = source === null ? null : createMermaidPreview(source, getViewMode, tasks)
  const toolbar = createCodeToolbar(lang, () => source ?? code.textContent ?? '', chart?.exportButton)

  // 工具条位于 pre 外，保留原有语法高亮和行号。图表则在原位置替换源码。
  const card = document.createElement('div')
  card.className = 'code-card'
  pre.replaceWith(card)
  card.append(toolbar.bar, chart?.diagram ?? pre)
  return {
    resume() {
      toolbar.resume()
      chart?.resume()
    },
    pause() {
      toolbar.pause()
      chart?.pause()
    },
    destroy() {
      toolbar.destroy()
      chart?.destroy()
    },
  }
}

/** 按块元素管理代码卡。暂离块档保留节点，重画或换文档时废弃其回调和任务。 */
export function createCodePreviews(getViewMode: () => ViewMode) {
  const tasks = createMermaidTasks()
  const cards = new Map<HTMLElement, CodeCard>()
  let paused = false

  function release(block: HTMLElement) {
    cards.get(block)?.destroy()
    cards.delete(block)
  }

  return {
    decorate(block: HTMLElement, preview: HTMLElement) {
      const card = decorateCodeBlock(preview, getViewMode, tasks)
      if (!card) return
      release(block)
      cards.set(block, card)
      card.resume()
    },
    release,
    pause() {
      if (paused) return
      paused = true
      for (const card of cards.values()) card.pause()
    },
    resume() {
      if (!paused) return
      paused = false
      for (const card of cards.values()) card.resume()
    },
    reset() {
      for (const card of cards.values()) card.destroy()
      cards.clear()
      paused = false
    },
    whenIdle: tasks.whenIdle,
  }
}
