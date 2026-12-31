import { createDocumentSave } from './documentSave.ts'
import type { FileDocument } from './documentFile.ts'
import { createFileBinding } from './fileBinding.ts'
import { createFileOpen } from './fileOpen.ts'
import { createFileReload } from './fileReload.ts'
import { createFileEvents } from './fileEvents.ts'
import {
  detectEnv,
  takePendingOpen,
  pickAndRead,
  pickSavePath,
  read,
  save,
  bindDocument,
  recentList,
  recentClear,
  onOpen,
  onFileChanged,
  onCloseRequest,
  openWithApp,
  openWithDefault,
  revealInFolder,
} from '@lector/shell-web'
import { createRecentFiles } from './recentFiles.ts'
import { createExternalAppCommands } from './externalAppCommands.ts'
import { getSettings, setSettings } from './settings.ts'
import { showToast } from './feedback.ts'
import { createFileView, type FileChrome } from './fileView.ts'
import { t } from './i18n.ts'
import { createRecoveryController } from './recoveryController.ts'

const defaultFileIO = {
  detectEnv,
  takePendingOpen,
  pickAndRead,
  pickSavePath,
  read,
  save,
  bindDocument,
  recentList,
  recentClear,
  onOpen,
  onFileChanged,
  onCloseRequest,
  openWithApp,
  openWithDefault,
  revealInFolder,
}
export type FileIO = typeof defaultFileIO

interface FileControllerDeps {
  doc: FileDocument
  chrome: FileChrome
  io?: FileIO
}

export function createFileController({ doc, chrome, io = defaultFileIO }: FileControllerDeps) {
  const recovery = createRecoveryController(doc)

  let sessionChange = 0
  const view = createFileView(chrome, {
    onOpen: () => opening.openFromShellOrDialog(),
    onNew: () => opening.newDocument(),
    onOpenRecent: path => opening.openRecent(path),
    onClearRecent: () => recent.clear(),
    isSaving: () => doc.state().saving,
    onReload: () => reload.reloadFromDisk(t('externalReloaded')),
    onKeep: doc.acceptDiskMtime,
  })

  const recent = createRecentFiles({
    io, hasDocument: () => !!doc.state().path, showEmpty: view.showEmpty, notify: showToast,
  })
  const external = createExternalAppCommands({
    io, getPath: () => doc.state().path, getSettings, setSettings, notify: showToast,
  })

  const binding = createFileBinding({
    state: doc.state, io,
    onError(err) {
      console.error('[lector] bind document', err)
      showToast(t('openFailed'))
    },
  })

  const opening = createFileOpen({
    state: doc.state, io, binding, loadSession, closeSession, discard: recovery.discard,
    renderEmptyState: recent.renderEmptyState,
    persistToDisk: () => persistToDisk(),
    cancelReload: () => reload.cancel(),
    showLoading() {
      recent.invalidate()
      view.showLoading()
    },
  })

  const reload = createFileReload({
    state: doc.state, io, loadSession, discard: recovery.discard,
    pendingOpen: opening.pending, cancelOpen: opening.invalidate,
    showExternalChangeBar: view.showExternalChangeBar, notify: showToast,
  })

  const events = createFileEvents({
    io, openPath: opening.openPath, onFileChanged: reload.onFileChanged, canCloseWindow: opening.canCloseWindow,
    hasUnsavedChanges() {
      const { path, dirty } = doc.state()
      return !!path && dirty
    },
  })

  const { persistToDisk, saveAsFlow } = createDocumentSave({
    doc, io, reloadFromDisk: reload.reloadFromDisk, pendingBinding: binding.pending,
    onSaved: (previous, path) => {
      view.hideExternalBar()
      // 首次保存和另存为由壳在写盘成功后换绑，失败保留原有绑定。
      if (path !== previous) {
        recovery.discard(previous)
        view.documentChanged(path)
      }
    },
  })

  function invalidateRequests(): number {
    opening.invalidate()
    reload.cancel()
    recent.invalidate()
    return ++sessionChange
  }

  function loadSession(path: string, raw: string, mtimeMs = Date.now(), byteLen?: number) {
    const change = invalidateRequests()
    recovery.reset()
    view.prepareDocument()
    doc.loadSession(path, raw, mtimeMs, byteLen)
    // 编辑器加载会同步通知视图。若回调已换文档，旧流程不能再改标题或检查草稿。
    if (change !== sessionChange || doc.state().path !== path) return
    recovery.inspect(path, raw)
    view.documentChanged(path)
  }

  function closeSession(): void {
    const change = invalidateRequests()
    recovery.reset()
    doc.resetDocument()
    if (change !== sessionChange || doc.state().path) return
    view.hideExternalBar()
    recent.renderEmptyState()
    view.documentChanged(null)
  }

  function dispose(): void {
    invalidateRequests()
    opening.dispose()
    recent.dispose()
    external.dispose()
    events.dispose()
    recovery.dispose()
    view.hideExternalBar()
  }

  return {
    loadSession, persistToDisk, saveAsFlow,
    renderEmptyState: recent.renderEmptyState,
    currentDiskPath: external.currentDiskPath,
    openWithLabel: external.openWithLabel,
    openDefaultApp: external.openDefaultApp,
    revealCurrent: external.revealCurrent,
    openFromShellOrDialog: opening.openFromShellOrDialog,
    openPending: opening.openPending,
    pendingOpen: opening.pending,
    newDocument: opening.newDocument,
    closeFile: opening.closeFile,
    reloadFromDisk: reload.reloadFromDisk,
    bindShellEvents: events.bindShellEvents,
    bindCloseGuard: events.bindCloseGuard,
    dispose,
  }
}

export type FileController = ReturnType<typeof createFileController>
