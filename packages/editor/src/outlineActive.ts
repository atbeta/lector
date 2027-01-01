import type { OutlineRow } from './outlineTree.ts'

/** 每棵树独立记录当前行。小节切换只触碰新旧两条祖先链。 */
export function createOutlineActive(rows: ReadonlyMap<string, OutlineRow>, expand: (keys: string[]) => void) {
  let current: OutlineRow | undefined

  return function activate(id: string | null): void {
    const next = id === null ? undefined : rows.get(id)
    // 同一小节内滚动时尊重手动收起的分支。
    if (next === current) return
    current?.button.classList.remove('active')
    current?.button.removeAttribute('aria-current')
    for (let row = current?.parent; row; row = row.parent) {
      row.button.classList.remove('ancestor')
    }
    current = next
    if (!next) return

    const ancestors: string[] = []
    for (let row = next.parent; row; row = row.parent) {
      ancestors.push(row.key)
      row.button.classList.add('ancestor')
    }
    expand(ancestors)
    next.button.classList.add('active')
    next.button.setAttribute('aria-current', 'true')
    next.button.scrollIntoView({ block: 'nearest' })
  }
}
