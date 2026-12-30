import { getSettings } from './settings.ts'

interface EventDeps {
  io: Pick<typeof import('@lector/shell-web'), 'detectEnv' | 'onOpen' | 'onFileChanged' | 'onCloseRequest'>
  openPath(path: string): Promise<void>
  onFileChanged(event: { path: string; mtime_ms: number }): Promise<void>
  canCloseWindow(confirm: boolean): Promise<boolean>
  hasUnsavedChanges(): boolean
}

/** 每个窗口只注册一次。IPC 可能在控制器释放之后才返回取消订阅函数。 */
export function createFileEvents({ io, openPath, onFileChanged, canCloseWindow, hasUnsavedChanges }: EventDeps) {
  let disposed = false
  let eventsBound = false
  let guardBound = false
  let closing = false
  const subscriptions: Array<() => void> = []

  function track(registration: Promise<() => void>): void {
    void registration.then(stop => {
      if (disposed) stop()
      else subscriptions.push(stop)
    }).catch(err => console.error('[lector] file event', err))
  }

  function bindShellEvents(): void {
    if (disposed || eventsBound || io.detectEnv() !== 'shell') return
    eventsBound = true
    track(io.onOpen(event => { if (!disposed) return openPath(event.path) }))
    track(io.onFileChanged(event => { if (!disposed) return onFileChanged(event) }))
  }

  function bindCloseGuard(): void {
    if (disposed || guardBound) return
    guardBound = true
    // 桌面端关闭必须经 onCloseRequested，浏览器预览才使用 beforeunload。
    if (io.detectEnv() === 'shell') {
      track(io.onCloseRequest(async () => {
        if (disposed || closing) return 'stay'
        closing = true
        try {
          const close = await canCloseWindow(getSettings().closeAlwaysConfirmsChanges)
          return close && !disposed ? 'close' : 'stay'
        } finally {
          closing = false
        }
      }))
    } else {
      const beforeUnload = (event: BeforeUnloadEvent) => {
        if (getSettings().closeAlwaysConfirmsChanges && hasUnsavedChanges()) {
          event.preventDefault()
          event.returnValue = ''
        }
      }
      window.addEventListener('beforeunload', beforeUnload)
      subscriptions.push(() => window.removeEventListener('beforeunload', beforeUnload))
    }
  }

  function dispose(): void {
    disposed = true
    for (const stop of subscriptions.splice(0)) stop()
  }

  return { bindShellEvents, bindCloseGuard, dispose }
}
