import type { OutlineHeading } from './outlineModel.ts'

const STORAGE_KEY = 'lector-outline-collapsed'

// 重新解析可能换掉块 id。同级同名的分支共用原有偏好键。
export function outlineKey({ depth, text }: OutlineHeading): string {
  return `${depth}:${text}`
}

export function createOutlinePreferences(storage: () => Pick<Storage, 'getItem' | 'setItem'> = () => localStorage) {
  const collapsed = new Set<string>()

  function read(): void {
    try {
      const raw = storage().getItem(STORAGE_KEY)
      const keys: unknown = raw && JSON.parse(raw)
      if (!Array.isArray(keys)) return
      collapsed.clear()
      for (const key of keys) {
        if (typeof key === 'string') collapsed.add(key)
      }
    } catch {
      // 存储不可用或格式损坏时保留会话内的选择。
    }
  }

  function save(): void {
    try {
      storage().setItem(STORAGE_KEY, JSON.stringify([...collapsed]))
    } catch {
      // 无法持久化时本次会话仍然有效。
    }
  }

  function toggle(key: string): void {
    if (!collapsed.delete(key)) collapsed.add(key)
    save()
  }

  /** 一次跳转可能跨过多个折叠层级，只写一次偏好。 */
  function expand(keys: readonly string[]): string[] {
    const changed = keys.filter(key => collapsed.delete(key))
    if (changed.length) save()
    return changed
  }

  return { read, toggle, expand, isCollapsed: (key: string) => collapsed.has(key) }
}
