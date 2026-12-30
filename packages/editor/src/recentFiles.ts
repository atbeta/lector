import { t } from './i18n.ts'

interface RecentFilesDeps {
  io: Pick<typeof import('@lector/shell-web'), 'recentList' | 'recentClear'>
  hasDocument(): boolean
  showEmpty(paths: string[]): void
  notify(message: string): void
}

/** 窗口只缓存空态展示的前三项。点击后的读取、确认和换绑仍走统一的打开流程。 */
export function createRecentFiles({ io, hasDocument, showEmpty, notify }: RecentFilesDeps) {
  let cached: string[] = []
  let generation = 0
  let visible = false
  let disposed = false
  let clearing = false

  function invalidate(): void {
    visible = false
    generation++
  }

  async function refresh(ticket: number): Promise<void> {
    let paths: string[]
    try {
      paths = await io.recentList()
    } catch {
      // 列表不可用时保留首屏和上次成功的结果，仍可以新建或打开文件。
      return
    }
    if (ticket !== generation || hasDocument()) return
    cached = paths.slice(0, 3)
    showEmpty(cached)
  }

  function renderEmptyState(): void {
    if (disposed || hasDocument()) return
    visible = true
    // 首屏不等 IPC。切语言会重绘空态，清空期间不能再读回旧列表。
    showEmpty(cached)
    if (!clearing) void refresh(++generation)
  }

  async function clear(): Promise<void> {
    if (!visible || clearing || hasDocument()) return
    const ticket = ++generation
    clearing = true
    let cleared = false
    try {
      await io.recentClear()
      cached = []
      cleared = true
    } catch {
      // 清空失败时保留列表和重试入口。
    } finally {
      clearing = false
    }
    if (!visible || hasDocument()) return
    if (ticket !== generation) {
      // 清空期间打开又关闭了文件，新空态需要向壳确认最新记录。
      renderEmptyState()
      return
    }
    if (cleared) showEmpty(cached)
    notify(t(cleared ? 'recentCleared' : 'recentClearFailed'))
  }

  return { renderEmptyState, clear, invalidate, dispose() { disposed = true; invalidate() } }
}
