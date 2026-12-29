import { createDocumentSave } from './documentSave.ts'
import { documentVersion, sameVersion } from './documentSession.ts'
import {
  detectEnv,
  takePendingOpen,
  pickAndRead,
  pickSavePath,
  read,
  save,
  type ReadResult,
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
import { isAbsolutePath, baseName } from './paths.ts'
import { resolvedAppName } from './appInfo.ts'
import { getSettings, setSettings } from './settings.ts'
import { pushRecentApp } from '@lector/core'
import { showToast } from './feedback.ts'
import { confirmDiscard, showDialog } from './dialog.ts'
import { renderEmptyState as renderEmptyStateView, renderLoadingState as renderLoadingStateView } from './loadState.ts'
import { t } from './i18n.ts'
import type { DocumentEditor } from './documentEditor.ts'
import type { EditorChrome } from './editorChrome.ts'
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
  editor: Pick<DocumentEditor,
    'getSession' | 'captureSave' | 'markSaved' | 'setSaving' | 'resetDocument' |
    'loadSession' | 'acceptDiskMtime' | 'isLarge' | 'restoreDraft' | 'draftText' | 'onContentChange'>
  chrome: Pick<EditorChrome, 'elements' | 'setDocPresent' | 'renderStatus'>
  io?: FileIO
}

export function createFileController({ editor, chrome, io = defaultFileIO }: FileControllerDeps) {
  const recovery = createRecoveryController(editor)

  /**
   * 磁盘版本与本地改动冲突时的提示条（浮在顶栏下方，不插进正文流）。
   *
   * 两个动作对应两种意图，措辞要把后果说清楚：
   *   - 「加载磁盘版本」= 放弃我的未保存改动
   *   - 「保留我的改动」= 之后保存会覆盖磁盘上的版本
   * 不提供第三种「关掉不管」：那条路通向"下次保存时才发现冲突"，
   * 而那时用户已经想不起自己改了什么。
   */
  let externalBar: HTMLElement | null = null
  /** 提示条当前代表的磁盘 mtime：条已显示期间磁盘再变要跟着更新（见 showExternalChangeBar）。 */
  let externalMtimeMs = 0

  // 同一会话中也可能有多个读取同时在路上，只接纳最后发起的请求。
  let readTicket = 0
  let recentTicket = 0

  // 串行处理换绑，防止旧 IPC 回执或回滚覆盖下一篇文档。绑定完成后才允许首次渲染图片。
  let binding: Promise<void> | null = null

  async function replaceSession(ticket: number, path: string | null, commit: () => void): Promise<void> {
    const version = documentVersion(editor.getSession())
    const current = () => ticket === readTicket && sameVersion(version, editor.getSession()) && !editor.getSession().saving
    const apply = () => {
      const { dirty, source } = editor.getSession()
      if (dirty && source) recovery.discard(source.path)
      commit()
    }
    if (io.detectEnv() !== 'shell') {
      if (current()) apply()
      return
    }
    const bind = (target: string | null) => {
      const disk = target !== null && isAbsolutePath(target)
      return io.bindDocument(disk ? target : null, target !== null && !disk)
    }
    const run = async () => {
      if (!current()) return
      try {
        if (!(await bind(path))) return
        if (!current()) {
          // 等待期间用户继续输入或另选文件，恢复仍在屏幕上的会话。
          await bind(editor.getSession().source?.path ?? null)
          return
        }
      } catch (err) {
        console.error('[lector] bind document', err)
        showToast(t('openFailed'))
        return
      }
      apply()
    }
    const done = binding ? binding.then(run, run) : run()
    binding = done
    try {
      await done
    } finally {
      if (binding === done) binding = null
    }
  }

  const { persistToDisk, saveAsFlow } = createDocumentSave({
    editor, io, reloadFromDisk,
    pendingBinding: () => binding,
    renderStatus: () => chrome.renderStatus(),
    onSaved: (previous, path) => {
      hideExternalBar()
      // 首次保存和另存为由壳在写盘成功后换绑，失败保留原有绑定。
      if (path !== previous) recovery.discard(previous)
    },
  })

  function hideExternalBar(): void {
    externalBar?.remove()
    externalBar = null
  }

  function showExternalChangeBar(mtimeMs: number): void {
    // 条已显示也更新基准：磁盘可能连变多次，「保留我的改动」采纳的必须是最新那次
    // 的 mtime，否则保存时会拿过期基准再撞一次冲突对话框。
    externalMtimeMs = mtimeMs
    if (externalBar) return
    const bar = document.createElement('div')
    bar.className = 'recover-bar'
    bar.setAttribute('role', 'alert')
    const text = document.createElement('span')
    text.className = 'recover-text'
    text.textContent = t('externalChangedDirty')
    const reload = document.createElement('button')
    reload.type = 'button'
    reload.className = 'btn btn-primary'
    reload.textContent = t('externalReload')
    reload.addEventListener('click', async () => {
      hideExternalBar()
      await reloadFromDisk(t('externalReloaded'))
    })
    const keep = document.createElement('button')
    keep.type = 'button'
    keep.className = 'btn'
    keep.textContent = t('externalKeep')
    keep.addEventListener('click', () => {
      // 采纳磁盘的 mtime 作为新基准：等于告诉保存流程「这个磁盘版本我知道」，
      // 于是保存会覆盖它而不是再弹一次冲突确认——用户刚做过这个选择。
      editor.acceptDiskMtime(externalMtimeMs)
      hideExternalBar()
    })
    bar.append(text, reload, keep)
    document.body.appendChild(bar)
    externalBar = bar
  }

  function loadSession(path: string, raw: string, mtimeMs = Date.now(), byteLen?: number) {
    readTicket++
    recentTicket++
    hideExternalBar()
    recovery.reset()
    editor.loadSession(path, raw, mtimeMs, byteLen)
    recovery.inspect(path, raw)
    window.dispatchEvent(new Event('lector:doc-changed'))
  }

  /** 所有打开入口先读成功，再针对当前版本确认是否放弃未保存改动。 */
  async function acceptOpen(ticket: number, result: ReadResult): Promise<void> {
    if (ticket !== readTicket) return
    const session = editor.getSession()
    const version = documentVersion(session)
    if (io.detectEnv() === 'shell' && session.source?.path === result.path) return
    if (session.dirty && !(await confirmDiscard())) return
    if (ticket !== readTicket || !sameVersion(version, editor.getSession()) || session.saving) return
    await replaceSession(ticket, result.path, () => {
      loadSession(result.path, result.content, result.mtime_ms, result.byte_len)
    })
  }

  /**
   * 「打开文件」：**先选文件，再动当前文档**。
   *
   * 旧顺序是「先清屏 → 选文件」：点开对话框的瞬间当前文档就没了（标题变回 Lector、
   * 正文清空、侧栏下线），取消选择也回不来——脏文档还在这之前被确认丢弃过，
   * 于是用户看到的是「我什么都没选，文章没了」。这是数据丢失级的顺序错误，不是观感问题。
   *
   * 对话框本身是模态的，它就是「正在打开」的反馈，不需要先把屏幕擦干净来示意。
   * 选到文件之后才问「要不要丢弃未保存的修改」，被拒绝就原样留在原文档上。
   */
  let openInFlight = false
  async function openFromShellOrDialog() {
    // 双击/连点不该弹出两个对话框
    if (openInFlight) return
    openInFlight = true
    const ticket = ++readTicket
    try {
      let picked: Awaited<ReturnType<typeof io.pickAndRead>> = null
      try {
        picked = await io.pickAndRead()
      } catch (err) {
        // 读失败：当前文档一个字都不动，只报一次
        console.error('[lector] open failed', err)
        showToast(`${t('openFailed')}：${String(err)}`)
        return
      }
      // 取消选择：原样退出。不换标题、不清正文、不出空态
      if (!picked) return
      await acceptOpen(ticket, picked)
    } finally {
      openInFlight = false
    }
  }

  /** 新建、关文档和关窗口共用同一条离开规则。弹窗和写盘期间仍可能切换文档。 */
  async function canLeave(body: string): Promise<boolean> {
    const session = editor.getSession()
    const version = documentVersion(session)
    if (session.saving) return false
    if (!session.dirty) return true
    const choice = await showDialog({
      title: t('newUnsavedTitle'),
      body,
      actions: [
        { id: 'cancel', label: t('cancelAction') },
        { id: 'discard', label: t('discardAction'), danger: true },
        { id: 'save', label: t('saveAction'), primary: true },
      ],
    })
    if (!sameVersion(version, editor.getSession())) return false
    if (choice === 'save') {
      const saved = await persistToDisk()
      const now = editor.getSession()
      return saved && now.sessionId === version.sessionId && !now.dirty
    }
    return choice === 'discard'
  }

  async function newDocument(): Promise<void> {
    const ticket = ++readTicket
    if (!(await canLeave(t('newUnsavedBody')))) return
    const path = t('untitledName')
    await replaceSession(ticket, path, () => loadSession(path, ''))
  }

  async function closeFile(): Promise<void> {
    if (!editor.getSession().source) return
    const ticket = ++readTicket
    if (!(await canLeave(t('closeUnsavedBody')))) return
    await replaceSession(ticket, null, () => {
      readTicket++
      recovery.reset()
      editor.resetDocument()
      hideExternalBar()
      renderEmptyState()
    })
  }

  /** 当前文档的磁盘绝对路径；未命名占位路径返回 null（壳侧同样会拒绝）。 */
  function currentDiskPath(): string | null {
    const p = editor.getSession().source?.path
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

  async function reloadFromDisk(feedback = t('reloadedFromDisk')) {
    const session = editor.getSession()
    const src = session.source
    if (!src) return
    const ticket = ++readTicket
    const version = documentVersion(session)
    if (session.dirty) {
      const choice = await showDialog({
        title: t('reloadConfirmTitle'),
        body: t('reloadConfirmBody'),
        actions: [
          { id: 'cancel', label: t('cancelAction') },
          { id: 'reload', label: t('reloadAction'), danger: true },
        ],
      })
      if (choice !== 'reload' || ticket !== readTicket || !sameVersion(version, editor.getSession())) return
    }
    try {
      const res = await io.read(src.path)
      const now = editor.getSession()
      // 换文档、另存为、保存成功都会更换 source。过期读结果没有权力替换正文。
      if (ticket !== readTicket || now.source !== src || now.saving) return
      if (!sameVersion(version, now)) {
        if (res.mtime_ms !== src.mtimeMs) showExternalChangeBar(res.mtime_ms)
        return
      }
      if (now.dirty) recovery.discard(src.path)
      loadSession(res.path, res.content, res.mtime_ms, res.byte_len)
      showToast(feedback)
    } catch {
      if (ticket === readTicket) showToast(t('reloadFailed'))
    }
  }

  function bindShellEvents() {
    if (io.detectEnv() !== 'shell') return
    // 壳把最终路径交给 web（双击 / 单实例转发）
    void io.onOpen(async (e) => {
      const ticket = ++readTicket
      // 与「打开文件」同一条顺序：先把新文件读进来，再问要不要丢弃当前文档。
      // 反过来（先确认、后读取）在读取失败时会让用户白丢一次修改决定。
      let res: Awaited<ReturnType<typeof io.read>>
      try {
        res = await io.read(e.path)
      } catch {
        showToast(t('readFailed'))
        return
      }
      await acceptOpen(ticket, res)
    })
    // 外部变更（watch 回调）
    //
    // 三种情况分开处理，因为「代价」完全不同：
    //   1. 自己刚保存完 —— 忽略。保存会让文件变化，watcher 也会响，
    //      没有 mtime 判据的话每次 ⌘S 都会触发一次假的「外部修改」。
    //   2. 正文干净 —— 直接换成磁盘版本**并说明**。可丢的东西为零，
    //      静默重载唯一的毛病是用户看到内容自己变了却不知为何。
    //   3. 正文有未保存改动 —— 绝不自动覆盖，给可操作的选择：
    //      这是唯一会丢东西的分支，一句 toast 既没说清丢了什么，
    //      也没给"我要哪个版本"的入口。
    void io.onFileChanged(async (e) => {
      const src = editor.getSession().source
      if (!src || e.path !== src.path) return
      // 自己刚写完盘引起的 watcher 回调：dirty/mtime 都还没更新，只有这个窗口能识别
      if (editor.getSession().saving) return
      if (e.mtime_ms <= (src.mtimeMs ?? 0)) return
      if (!editor.getSession().dirty) {
        await reloadFromDisk(t('externalReloaded'))
        return
      }
      showExternalChangeBar(e.mtime_ms)
    })
  }

  // 关闭脏文档前的确认。壳里必须走 Tauri 的 onCloseRequested（窗口 X / 自绘关闭键 /
  // macOS 的 ⌘W 都经它）；beforeunload 在 WebView2 下拦不住，脏文档会被静默关掉。
  // 浏览器预览没有壳，退回 beforeunload 的浏览器原生提示（仅预览用）。
  function bindCloseGuard(): void {
    if (io.detectEnv() === 'shell') {
      void io.onCloseRequest(async () => {
        if (binding || editor.getSession().saving) return 'stay'
        if (!getSettings().closeAlwaysConfirmsChanges) return 'close'
        if (!(await canLeave(t('closeUnsavedBody')))) return 'stay'
        const { dirty, source } = editor.getSession()
        if (dirty && source) recovery.discard(source.path)
        return 'close'
      })
    } else {
      window.addEventListener('beforeunload', (e) => {
        if (getSettings().closeAlwaysConfirmsChanges && editor.getSession().dirty && editor.getSession().source) {
          e.preventDefault()
          e.returnValue = ''
        }
      })
    }
  }

  // 加载 / 空态已抽到 loadState.ts。这里提供 main.ts 的 facade,把所有
  // 用到的依赖(全局引用 + 打开回调)一次性注入,避免 loadState 知道 main.ts 的
  // 内部状态,反过来也避免主流程再散落两份 empty/loading 模板。
  const loadStateDeps = {
    contentEl: chrome.elements.contentEl,
    fileNameEl: chrome.elements.fileNameEl,
    onOpen: () => void openFromShellOrDialog(),
    onNew: () => void newDocument(),
    recentFiles: [] as string[],
    onOpenRecent: (path: string) => openRecent(path),
    onClearRecent: () => clearRecentList(),
  }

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
    loadStateDeps.recentFiles = []
    // 空态还在屏幕上就把列表就地拿掉，不重新拉取——刚清完又异步塞回来会显得「没清掉」。
    if (!editor.getSession().source) renderEmptyStateView(loadStateDeps)
    showToast(t('recentCleared'))
  }

  /**
   * 从「最近打开」里开一个：路径已经知道，所以只差读取与绑定。
   * 与 pickAndRead 之后那段走同一条路（读 → 绑定窗口 → 监听 → loadSession），
   * 不另开一条平行的打开路径——两条路径早晚会在脏检查、监听、标题上走出差异。
   */
  async function openRecent(path: string): Promise<void> {
    const ticket = ++readTicket
    try {
      await acceptOpen(ticket, await io.read(path))
    } catch (err) {
      // 文件被移动/删除是「最近打开」最常见的失败——必须说出来，不能静默什么都不发生
      console.error('[lector] open recent', err)
      const name = path.split(/[\\/]/).filter(Boolean).pop() ?? path
      showToast(t('openRecentFailed', { name }))
    }
  }

  function renderEmptyState(): void {
    if (editor.getSession().source) return
    chrome.setDocPresent(false)
    renderEmptyStateView(loadStateDeps)
    // 最近打开是异步来的（壳里读文件、预览里恒空），先渲染空态再补列表：
    // 首屏不该为一个次要区块等一次 IPC。
    const ticket = ++recentTicket
    void io.recentList().then((paths) => {
      // 期间可能已经打开了别的文件——那就别再往已经消失的空态里塞列表
      if (ticket !== recentTicket || editor.getSession().source) return
      loadStateDeps.recentFiles = paths.slice(0, 3)
      renderEmptyStateView(loadStateDeps)
    })
  }
  /** 冷启动的读盘也使用打开请求的序号，不能覆盖期间新建或打开的文件。 */
  async function openPending(): Promise<void> {
    if (editor.getSession().source) return
    const ticket = ++readTicket
    recentTicket++
    chrome.setDocPresent(false)
    renderLoadingStateView(loadStateDeps)
    let path: string | null = null
    try {
      path = await io.takePendingOpen()
      if (path && ticket === readTicket) await acceptOpen(ticket, await io.read(path))
    } catch (err) {
      console.error('[lector] pending open', err)
    }
    if (path && !editor.getSession().source && !binding && io.detectEnv() === 'shell') {
      // 冷启动读失败或被取消，取走的待打开路径仍占着壳侧登记。
      await replaceSession(readTicket, null, () => {})
    }
    // 包括期间打开对话框又取消的情况，不能让窗口停在加载态。
    if (!editor.getSession().source) renderEmptyState()
  }

  return {
    loadSession,
    openFromShellOrDialog,
    persistToDisk,
    newDocument,
    closeFile,
    saveAsFlow,
    currentDiskPath,
    openDefaultApp,
    openWithLabel,
    revealCurrent,
    reloadFromDisk,
    renderEmptyState,
    openPending,
    bindShellEvents,
    bindCloseGuard,
  }
}

export type FileController = ReturnType<typeof createFileController>
