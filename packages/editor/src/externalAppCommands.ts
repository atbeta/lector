import { pushRecentApp, type EditorSettings } from '@lector/core'
import { resolvedAppName } from './appInfo.ts'
import { t } from './i18n.ts'
import { isAbsolutePath } from './paths.ts'

interface ExternalAppDeps {
  io: Pick<typeof import('@lector/shell-web'), 'openWithApp' | 'openWithDefault' | 'revealInFolder'>
  getPath(): string | null
  getSettings(): EditorSettings
  setSettings(settings: EditorSettings): void
  notify(message: string): void
}

export function createExternalAppCommands({ io, getPath, getSettings, setSettings, notify }: ExternalAppDeps) {
  let disposed = false

  function currentDiskPath(): string | null {
    const path = getPath()
    return path && isAbsolutePath(path) ? path : null
  }

  function openWithLabel(): string {
    const app = getSettings().externalApp.trim()
    return app ? t('menuOpenWith', { app: resolvedAppName(app) }) : t('menuOpenDefault')
  }

  async function run(command: 'open' | 'reveal'): Promise<void> {
    if (disposed) return
    const path = currentDiskPath()
    if (!path) {
      notify(t('menuNeedDiskFile'))
      return
    }
    const { externalApp, externalAppArgs } = getSettings()
    const app = externalApp.trim()
    try {
      if (command === 'reveal') return await io.revealInFolder(path)
      if (!app) return await io.openWithDefault(path)
      await io.openWithApp(path, app, externalAppArgs)
    } catch {
      if (!disposed) notify(t('openFailed'))
      return
    }
    // 启动期间可能改过设置。只把实际启动成功的应用合入最新记录。
    if (disposed) return
    const latest = getSettings()
    if (latest.externalAppRecent[0] !== app) {
      setSettings({ ...latest, externalAppRecent: pushRecentApp(latest.externalAppRecent, app) })
    }
  }

  return {
    currentDiskPath, openWithLabel,
    openDefaultApp: () => run('open'),
    revealCurrent: () => run('reveal'),
    dispose() { disposed = true },
  }
}
