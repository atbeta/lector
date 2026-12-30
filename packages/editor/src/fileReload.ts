import type { ReadResult } from '@lector/shell-web'
import { sameBaseline, sameFileVersion, type FileState } from './documentFile.ts'
import { showDialog } from './dialog.ts'
import { t } from './i18n.ts'

interface ReloadDeps {
  state(): FileState
  io: Pick<typeof import('@lector/shell-web'), 'read'>
  pendingOpen(): Promise<void> | null
  cancelOpen(): void
  loadSession(path: string, raw: string, mtimeMs: number, byteLen: number): void
  discard(path: string): void
  showExternalChangeBar(mtimeMs: number): void
  notify(message: string): void
}

/** 只重载当前文件。后台通知不能抢占用户正在进行的打开、关闭或换绑。 */
export function createFileReload({
  state, io, pendingOpen, cancelOpen, loadSession, discard, showExternalChangeBar, notify,
}: ReloadDeps) {
  let generation = 0
  let watching: { version: FileState; mtime: number; done: Promise<void> } | null = null

  function cancel() {
    generation++
    watching = null
  }

  async function reload(version: FileState, feedback: string): Promise<void> {
    if (!version.path || version.saving) return
    const ticket = ++generation
    const current = (now: FileState) => ticket === generation && sameBaseline(version, now) && !now.saving
    if (version.dirty) {
      const choice = await showDialog({
        title: t('reloadConfirmTitle'),
        body: t('reloadConfirmBody'),
        actions: [
          { id: 'cancel', label: t('cancelAction') },
          { id: 'reload', label: t('reloadAction'), danger: true },
        ],
      })
      const now = state()
      if (choice !== 'reload' || !current(now) || !sameFileVersion(version, now)) return
    }
    let result: ReadResult
    try {
      result = await io.read(version.path)
    } catch {
      if (current(state())) notify(t('reloadFailed'))
      return
    }
    const now = state()
    // 同路径、同时间戳的保存也会推进基线。等待期间有输入时只能提示，不能覆盖。
    if (!current(now)) return
    if (version.revision !== now.revision) {
      if (result.mtime_ms !== version.mtimeMs) showExternalChangeBar(result.mtime_ms)
      return
    }
    if (now.dirty) discard(version.path)
    loadSession(result.path, result.content, result.mtime_ms, result.byte_len)
    notify(feedback)
  }

  function reloadFromDisk(feedback = t('reloadedFromDisk')): Promise<void> {
    const version = state()
    if (!version.path || version.saving) return Promise.resolve()
    cancelOpen()
    cancel()
    return reload(version, feedback)
  }

  async function refresh(version: FileState, mtime: number): Promise<void> {
    // 打开失败或取消后仍要处理原文档的外部修改。成功换文档后旧事件自然失效。
    const ticket = generation
    let pending = pendingOpen()
    while (pending) {
      await pending
      if (ticket !== generation || !sameBaseline(version, state())) return
      pending = pendingOpen()
    }
    const now = state()
    if (now.saving) return
    if (now.dirty) showExternalChangeBar(mtime)
    else await reload(now, t('externalReloaded'))
  }

  async function onFileChanged({ path, mtime_ms: mtime }: { path: string; mtime_ms: number }): Promise<void> {
    const version = state()
    if (path !== version.path || version.saving || mtime <= version.mtimeMs) return
    // 同一版本可能连续触发多次监听。只合并进行中的读取，失败后相同事件仍可重试。
    if (watching && sameBaseline(version, watching.version) && mtime <= watching.mtime) return watching.done
    if (watching) cancel()
    const done = refresh(version, mtime)
    watching = { version, mtime, done }
    try {
      await done
    } finally {
      if (watching?.done === done) watching = null
    }
  }

  return { reloadFromDisk, onFileChanged, cancel }
}
