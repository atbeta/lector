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
import { isAbsolutePath } from './paths.ts'
import { resolvedAppName } from './appInfo.ts'
import { getSettings, setSettings } from './settings.ts'
import { pushRecentApp } from '@lector/core'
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

  let recentTicket = 0
  let sessionChange = 0
  const view = createFileView(chrome, {
    onOpen: () => opening.openFromShellOrDialog(),
    onNew: () => opening.newDocument(),
    onOpenRecent: path => opening.openRecent(path),
    onClearRecent: clearRecentList,
    isSaving: () => doc.state().saving,
    onReload: () => reload.reloadFromDisk(t('externalReloaded')),
    onKeep: doc.acceptDiskMtime,
  })

  const binding = createFileBinding({
    state: doc.state, io,
    onError(err) {
      console.error('[lector] bind document', err)
      showToast(t('openFailed'))
    },
  })

  const opening = createFileOpen({
    state: doc.state, io, binding, loadSession, closeSession, renderEmptyState, discard: recovery.discard,
    persistToDisk: () => persistToDisk(),
    cancelReload: () => reload.cancel(),
    showLoading() {
      recentTicket++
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
    recentTicket++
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
    renderEmptyState()
    view.documentChanged(null)
  }

  function dispose(): void {
    invalidateRequests()
    opening.dispose()
    events.dispose()
    recovery.dispose()
    view.hideExternalBar()
  }

  /** 当前文档的磁盘绝对路径；未命名占位路径返回 null（壳侧同样会拒绝）。 */
  function currentDiskPath(): string | null {
    const p = doc.state().path
    if (!p) return null
    return isAbsolutePath(p) ? p : null
  }

  /** 菜单标签：配了外部应用就写明是哪个（剥掉 .exe 等扩展名），没配才说"默认应用"（标签不能撒谎）。 */
  function openWithLabel(): string {
    const app = getSettings().externalApp.trim()
    return app ? t('menuOpenWith', { app: resolvedAppName(app) }) : t('menuOpenDefault')
  }

  /**
   * 用外部应用打开当前文件。
   * 配了「其他应用」就用它，没配就走系统默认——**菜单标签必须跟着变**
   * （见 documentMenus）：用户得知道会打开哪个程序，否则点了才知道是错的。
   */
  async function openDefaultApp(): Promise<void> {
    const p = currentDiskPath()
    if (!p) {
      showToast(t('menuNeedDiskFile'))
      return
    }
    const s = getSettings()
    const app = s.externalApp.trim()
    try {
      if (app) {
        await io.openWithApp(p, app, s.externalAppArgs)
        // 真正用过就把它提到"最近用过"最前：这个列表的语义是"用过"而不是"选过"——
        // 用几次才知道哪个顺手。纯顺序变化，界面不需要动。
        setSettings({ ...s, externalAppRecent: pushRecentApp(s.externalAppRecent, app) })
      } else await io.openWithDefault(p)
    } catch {
      showToast(t('openFailed'))
    }
  }

  /** 在系统文件管理器中显示当前文件。 */
  async function revealCurrent(): Promise<void> {
    const p = currentDiskPath()
    if (!p) {
      showToast(t('menuNeedDiskFile'))
      return
    }
    try {
      await io.revealInFolder(p)
    } catch {
      showToast(t('openFailed'))
    }
  }

  let recentFiles: string[] = []

  /**
   * 清空「最近打开」：**不弹确认**。
   *
   * 确认框是给「不可逆且有代价」的动作（放弃未保存改动、覆盖冲突版本）准备的。
   * 最近列表只是个便利缓存：清掉后照样能从文件对话框再打开、重新出现，
   * 代价几乎为零——为它挡一道确认，是拿用户的每一次点击换一个不存在的风险。
   * 清完给一句 toast 说明结果就够了。
   */
  async function clearRecentList(): Promise<void> {
    const ticket = ++recentTicket
    await io.recentClear()
    if (ticket !== recentTicket) return
    recentFiles = []
    // 空态还在屏幕上就把列表就地拿掉，不重新拉取——刚清完又异步塞回来会显得「没清掉」。
    if (!doc.state().path) view.showEmpty(recentFiles)
    showToast(t('recentCleared'))
  }

  function renderEmptyState(): void {
    if (doc.state().path) return
    view.showEmpty(recentFiles)
    // 最近打开是异步来的（壳里读文件、预览里恒空），先渲染空态再补列表：
    // 首屏不该为一个次要区块等一次 IPC。
    const ticket = ++recentTicket
    void io.recentList().then((paths) => {
      // 期间可能已经打开了别的文件——那就别再往已经消失的空态里塞列表
      if (ticket !== recentTicket || doc.state().path) return
      recentFiles = paths.slice(0, 3)
      view.showEmpty(recentFiles)
    })
  }

  return {
    loadSession, renderEmptyState, persistToDisk, saveAsFlow,
    currentDiskPath, openDefaultApp, openWithLabel, revealCurrent,
    openFromShellOrDialog: opening.openFromShellOrDialog,
    openPending: opening.openPending,
    newDocument: opening.newDocument,
    closeFile: opening.closeFile,
    reloadFromDisk: reload.reloadFromDisk,
    bindShellEvents: events.bindShellEvents,
    bindCloseGuard: events.bindCloseGuard,
    dispose,
  }
}

export type FileController = ReturnType<typeof createFileController>
