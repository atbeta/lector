import type { FindResults } from './findResults.ts'

export type FindStep = -1 | 0 | 1

/** 静默刷新保留仍然有效的序号。只有用户导航时才前进或后退一处。 */
export function findCursor(current: number, total: number, step: FindStep): number {
  if (!total) return 0
  const index = current >= 0 && current < total ? current : 0
  return (index + step + total) % total
}

/** 直接从分块计数定位，无需为每处命中再分配一个对象。 */
export function blockOccurrence(results: FindResults, cursor: number) {
  if (cursor < 0 || cursor >= results.total) return null
  for (const [id, count] of results.blocks) {
    if (cursor < count) return { id, nth: cursor }
    cursor -= count
  }
  return null
}
