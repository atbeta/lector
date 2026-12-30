import type { ReadResult } from '@lector/shell-web'
import { sameFileVersion, type FileState } from './documentFile.ts'
import type { createFileBinding } from './fileBinding.ts'
import { baseName } from './paths.ts'
import { t } from './i18n.ts'
import { confirmDiscard, showDialog } from './dialog.ts'
import { showToast } from './feedback.ts'

interface OpenDeps {
  state(): FileState
  io: Pick<typeof import('@lector/shell-web'), 'detectEnv' | 'takePendingOpen' | 'pickAndRead' | 'read'>
  binding: ReturnType<typeof createFileBinding>
  persistToDisk(): Promise<boolean>
  discard(path: string): void
  loadSession(path: string, raw: string, mtimeMs?: number, byteLen?: number): void
  closeSession(): void
  showLoading(): void
  renderEmptyState(): void
  cancelReload(): void
}

type Current = () => boolean

/** 只有最后发起的打开、新建或关闭可以提交。等待选择或读盘期间，旧正文始终可用。 */
export function createFileOpen({
  state, io, binding, persistToDisk, discard, loadSession, closeSession, showLoading, renderEmptyState, cancelReload,
}: OpenDeps) {
  let generation = 0
  let pending: Promise<void> | null = null
  let picking = false
  let disposed = false

  function invalidate() {
    generation++
    pending = null
  }

  async function request(run: (current: Current) => Promise<void>): Promise<void> {
    if (disposed) return
    cancelReload()
    const ticket = ++generation
    const current = () => ticket === generation
    const done = run(current)
    if (current()) pending = done
    try {
      await done
    } finally {
      if (pending === done) pending = null
    }
  }

  function discardChanges(version: FileState): void {
    if (version.dirty && version.path) discard(version.path)
  }

  function replace(version: FileState, path: string | null, current: Current, apply: () => void) {
    return binding.replace(version, path, current, () => {
      discardChanges(version)
      apply()
    })
  }

  /** 对话框、最近打开、壳转发和冷启动共用先读后确认的顺序。 */
  async function accept(current: Current, result: ReadResult): Promise<void> {
    if (!current()) return
    const version = state()
    if (io.detectEnv() === 'shell' && version.path === result.path) return
    if (version.dirty && !(await confirmDiscard())) return
    await replace(version, result.path, current, () => {
      loadSession(result.path, result.content, result.mtime_ms, result.byte_len)
    })
  }

  async function openFromShellOrDialog(): Promise<void> {
    if (picking) return
    picking = true
    try {
      await request(async current => {
        let result: ReadResult | null
        try {
          result = await io.pickAndRead()
        } catch (err) {
          if (current()) showToast(`${t('openFailed')}：${String(err)}`)
          return
        }
        if (result) await accept(current, result)
      })
    } finally {
      picking = false
    }
  }

  function openPath(path: string, recent = false): Promise<void> {
    return request(async current => {
      let result: ReadResult
      try {
        result = await io.read(path)
      } catch {
        if (current()) showToast(recent ? t('openRecentFailed', { name: baseName(path) }) : t('readFailed'))
        return
      }
      await accept(current, result)
    })
  }

  async function openPending(): Promise<void> {
    if (disposed || state().path) return
    showLoading()
    await request(async current => {
      let path: string | null = null
      try {
        path = await io.takePendingOpen()
        if (path && current()) await accept(current, await io.read(path))
      } catch (err) {
        console.error('[lector] pending open', err)
      }
      if (disposed) return
      // 读失败或被取消时，取走的待打开路径仍占着壳侧登记。队列执行时再次确认窗口为空。
      if (path && !state().path && io.detectEnv() === 'shell') {
        await binding.replace(state(), null, () => !disposed && !state().path, () => {})
      }
      if (!disposed && !state().path) renderEmptyState()
    })
  }

  /** 返回批准离开的确切版本。选择保存时只接受同一会话刚写完的干净版本。 */
  async function approveLeave(body: string, current: Current): Promise<FileState | null> {
    const version = state()
    if (version.saving) return null
    if (!version.dirty) return version
    const choice = await showDialog({
      title: t('newUnsavedTitle'), body,
      actions: [
        { id: 'cancel', label: t('cancelAction') },
        { id: 'discard', label: t('discardAction'), danger: true },
        { id: 'save', label: t('saveAction'), primary: true },
      ],
    })
    if (!current() || !sameFileVersion(version, state())) return null
    if (choice === 'discard') return version
    if (choice !== 'save' || !(await persistToDisk())) return null
    const now = state()
    return now.sessionId === version.sessionId && !now.dirty ? now : null
  }

  function newDocument(): Promise<void> {
    return request(async current => {
      const version = await approveLeave(t('newUnsavedBody'), current)
      if (!version) return
      const path = t('untitledName')
      await replace(version, path, current, () => loadSession(path, ''))
    })
  }

  async function closeFile(): Promise<void> {
    if (!state().path) return
    await request(async current => {
      const version = await approveLeave(t('closeUnsavedBody'), current)
      if (version) await replace(version, null, current, closeSession)
    })
  }

  async function canCloseWindow(confirm: boolean): Promise<boolean> {
    if (binding.pending() || state().saving) return false
    if (!confirm) return true
    const ticket = generation
    const current = () => ticket === generation && !binding.pending() && !state().saving
    const version = await approveLeave(t('closeUnsavedBody'), current)
    if (!version || !current() || !sameFileVersion(version, state())) return false
    discardChanges(version)
    return true
  }

  return {
    openFromShellOrDialog, openPending, newDocument, closeFile, canCloseWindow, invalidate,
    openRecent: (path: string) => openPath(path, true),
    openPath, pending: () => pending,
    dispose() { disposed = true; invalidate() },
  }
}
