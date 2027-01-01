export type ViewMode = 'read' | 'edit' | 'source'

/** 顺序 = 分段控件里的顺序 = ⌘1/⌘2/⌘3 的顺序。 */
export const VIEW_MODES: readonly ViewMode[] = ['read', 'edit', 'source']

export function nextViewMode(mode: ViewMode): ViewMode {
  return VIEW_MODES[(VIEW_MODES.indexOf(mode) + 1) % VIEW_MODES.length]!
}

/** 档位跟随编辑器，换文档时保留。顶栏、快捷键和文档加载共用同一套切档规则。 */
export function createViewMode({ isLarge, sourceMounted, defocus, render, onChange }: {
  isLarge(): boolean
  sourceMounted(): boolean
  defocus(): void
  render(): Promise<void>
  onChange(): void
}) {
  let current: ViewMode = 'read'
  let lastBlocks: 'read' | 'edit' = 'read'
  let generation = 0

  /** 换文档保留所选档位，但旧的失焦和通知不能再发起绘制。 */
  function cancelTransition(): void {
    generation++
  }

  async function setViewMode(next: ViewMode): Promise<void> {
    if (current === next) return
    const large = isLarge()
    if (large && next !== 'source') return
    const ticket = ++generation
    const previous = current
    const leavingEdit = lastBlocks === 'edit' && next === 'read' && !sourceMounted()
    current = next
    if (next !== 'source') lastBlocks = next

    // 失焦和通知都可同步重入。只有最后一次选择负责交接正文。
    if (leavingEdit) defocus()
    if (ticket !== generation) return
    onChange()
    if (ticket !== generation || large) return
    if (next === 'source' || previous === 'source' || sourceMounted()) await render()
  }

  return {
    getViewMode: () => current, setViewMode, cancelTransition,
    restoreBlockMode: () => setViewMode(lastBlocks),
  }
}
