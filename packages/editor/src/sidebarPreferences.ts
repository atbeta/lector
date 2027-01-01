/** 保持与 base.css 的 --sidebar-w 初值一致。开合和宽度是窗口查看偏好。 */
export const SIDEBAR_W = 288
export const SIDEBAR_MIN = 200
export const SIDEBAR_MAX = 420
const OPEN_KEY = 'lector-sidebar'
const WIDTH_KEY = 'lector-sidebar-w'

export function clampSidebarWidth(width: number): number {
  if (!Number.isFinite(width)) return SIDEBAR_W
  return Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_MIN, Math.round(width)))
}

export function createSidebarPreferences(storage: () => Pick<Storage, 'getItem' | 'setItem'> = () => localStorage) {
  function read(key: string): string | null {
    try {
      return storage().getItem(key)
    } catch {
      return null
    }
  }

  function write(key: string, value: string): void {
    try {
      storage().setItem(key, value)
    } catch {
      // 持久化被禁用时，交互仍然在当前窗口生效。
    }
  }

  function readOpen(): boolean | null {
    const value = read(OPEN_KEY)
    return value === 'open' ? true : value === 'closed' ? false : null
  }

  function readWidth(): number {
    const value = read(WIDTH_KEY)?.trim()
    return value ? clampSidebarWidth(Number(value)) : SIDEBAR_W
  }

  return {
    readOpen, readWidth,
    saveOpen: (open: boolean) => write(OPEN_KEY, open ? 'open' : 'closed'),
    saveWidth: (width: number) => write(WIDTH_KEY, String(clampSidebarWidth(width))),
  }
}
