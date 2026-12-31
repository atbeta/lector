import { DEFAULT_SETTINGS, isPlausibleAppPath, pushRecentApp, withReadingTheme } from '@lector/core'
import type { EditorSettings, ReadingThemeId } from '@lector/core'
import { getSettings, notify, setSettings } from './settings.ts'
import type { InteractionScope } from './interactionLifecycle.ts'

interface SettingsStore {
  read(): EditorSettings
  write(settings: EditorSettings): void
  subscribe(sync: (settings: EditorSettings) => void): () => void
}

const store: SettingsStore = { read: getSettings, write: setSettings, subscribe: notify }

/** 每次写入只合并当前操作涉及的字段。控件共用一个订阅，程序同步不回写设置。 */
export function createSettingsForm(scope: InteractionScope, { read, write, subscribe } = store) {
  const { signal } = scope
  const bindings: Array<(settings: EditorSettings) => void> = []
  let selected = read().externalApp
  let choice = 0

  scope.own(subscribe(settings => {
    if (selected !== settings.externalApp) {
      selected = settings.externalApp
      choice++
    }
    for (const sync of bindings) sync(settings)
  }))
  scope.own(() => { bindings.length = 0 })

  function watch(sync: (settings: EditorSettings) => void) {
    if (signal.aborted) return
    bindings.push(sync)
    sync(read())
  }

  function patch(changes: Partial<EditorSettings>) {
    if (!signal.aborted) write({ ...read(), ...changes })
  }

  function reset() {
    choice++
    if (!signal.aborted) write(DEFAULT_SETTINGS)
  }

  function readingTheme(id: ReadingThemeId) {
    if (!signal.aborted) write(withReadingTheme(read(), id))
  }

  function setImageCopy(copy: boolean) {
    // 不留本地副本时必须当场上传，两处变更只发一次通知。
    patch(copy ? { imageCopy: true } : { imageCopy: false, imageUploadAuto: true })
  }

  function selectApp(path: string) {
    choice++
    patch({ externalApp: path })
  }

  function removeApp(path: string) {
    choice++
    const s = read()
    patch({
      externalAppRecent: s.externalAppRecent.filter(item => item !== path),
      externalApp: s.externalApp === path ? '' : s.externalApp,
    })
  }

  function addApp(value: string, picked = false) {
    const path = value.trim()
    if (!path) return
    choice++
    // 手输的 PATH 命令可以选用，但不要让半截路径挤掉最近列表。
    const recent = read().externalAppRecent
    patch({
      externalApp: path,
      externalAppRecent: picked || isPlausibleAppPath(path) ? pushRecentApp(recent, path) : recent,
    })
  }

  async function browse(pick: () => Promise<string | null>) {
    if (signal.aborted) return
    const ticket = ++choice
    let path: string | null
    try {
      path = await pick()
    } catch (error) {
      if (!signal.aborted && ticket === choice) throw error
      return
    }
    if (path && !signal.aborted && ticket === choice) addApp(path, true)
  }

  return { read, watch, patch, reset, readingTheme, setImageCopy, selectApp, removeApp, addApp, browse, signal }
}

export type SettingsForm = ReturnType<typeof createSettingsForm>
