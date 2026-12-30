export type ViewMode = 'read' | 'edit' | 'source'

/** 顺序 = 分段控件里的顺序 = ⌘1/⌘2/⌘3 的顺序。 */
export const VIEW_MODES: readonly ViewMode[] = ['read', 'edit', 'source']

export function nextViewMode(mode: ViewMode): ViewMode {
  return VIEW_MODES[(VIEW_MODES.indexOf(mode) + 1) % VIEW_MODES.length]!
}

/** 档位跟随编辑器，换文档时保留。顶栏、快捷键和文档加载共用同一套切档规则。 */
export function createViewMode({ isLarge, defocus, render, onChange }: {
  isLarge(): boolean
  defocus(): void
  render(): Promise<void>
  onChange(): void
}) {
  let current: ViewMode = 'read'

  async function setViewMode(next: ViewMode): Promise<void> {
    if (current === next) return
    // 大文件只允许源码档，整篇 CM 由加载流程挂载，不触发块渲染。
    const large = isLarge()
    if (large && next !== 'source') return
    const previous = current
    current = next
    // 只有编辑档能嵌入聚焦块。源码档由 render 统一交回正文，避免失焦再重画一次。
    if (previous === 'edit' && next === 'read') defocus()
    onChange()
    if (!large && (next === 'source' || previous === 'source')) await render()
  }

  return { getViewMode: () => current, setViewMode }
}
