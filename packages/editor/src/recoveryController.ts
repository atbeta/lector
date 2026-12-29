import { getSettings } from './settings.ts'
import { readRecovery, rememberRecovery, forgetRecovery, type Recovery } from './recovery.ts'
import { showToast } from './feedback.ts'
import { t } from './i18n.ts'
import { sameFileVersion, type FileDocument, type FileState } from './documentFile.ts'
import { isAbsolutePath } from './paths.ts'

type RecoveryDeps = Pick<FileDocument, 'state' | 'restoreDraft' | 'captureDraft' | 'onContentChange'>

/** 每个窗口一份草稿控制器。只处理有磁盘身份的文档，使用与写盘相同的编码。 */
export function createRecoveryController({
  state, restoreDraft, captureDraft, onContentChange,
}: RecoveryDeps) {
  let pendingRecovery: Recovery | null = null
  let recoveryBar: HTMLElement | null = null
  let recoveryTimer: number | null = null

  /** 输入停下来再记草稿：每敲一个字都写 IndexedDB，长文档会肉眼可见地卡。 */
  function scheduleRecoveryWrite(version: FileState): void {
    recoveryTimer = window.setTimeout(() => {
      recoveryTimer = null
      // “保留我的改动”会更新磁盘时间戳，正文未变，仍应写入等待中的草稿。
      const now = state()
      if (now.sessionId !== version.sessionId || now.revision !== version.revision || now.path !== version.path) return
      if (!now.path || !now.dirty || !getSettings().recoverUnsaved) return
      const content = captureDraft()
      if (content !== null) void rememberRecovery(now.path, content)
    }, 1200)
  }

  function hideRecoveryBar(): void {
    recoveryBar?.remove()
    recoveryBar = null
  }

  /**
   * 提示条固定在顶栏下方，而不是插进正文流：插进 #content 会被任何一次重渲染
   * （切模式、改设置、编辑落块）冲掉，而这条提示必须一直在，直到用户做出选择。
   */
  function showRecoveryBar(): void {
    if (!pendingRecovery || recoveryBar) return
    const bar = document.createElement('div')
    bar.className = 'recover-bar'
    bar.setAttribute('role', 'alert')
    const text = document.createElement('span')
    text.className = 'recover-text'
    text.textContent = t('recoverFound', { time: new Date(pendingRecovery.at).toLocaleString() })
    const restore = document.createElement('button')
    restore.type = 'button'
    restore.className = 'btn btn-primary'
    restore.textContent = t('recoverRestore')
    const draft = pendingRecovery
    restore.addEventListener('click', () => {
      if (draft !== pendingRecovery) return
      if (restoreDraft(draft.content)) showToast(t('recoverRestored'))
    })
    const discardButton = document.createElement('button')
    discardButton.type = 'button'
    discardButton.className = 'btn'
    discardButton.textContent = t('recoverDiscard')
    discardButton.addEventListener('click', () => {
      if (draft === pendingRecovery) discard(draft.path)
    })
    bar.append(text, restore, discardButton)
    document.body.appendChild(bar)
    recoveryBar = bar
  }

  let inspection = 0

  function reset(): void {
    inspection++
    pendingRecovery = null
    hideRecoveryBar()
    if (recoveryTimer !== null) window.clearTimeout(recoveryTimer)
    recoveryTimer = null
  }

  function discard(path: string): void {
    if (path === state().path) reset()
    if (isAbsolutePath(path)) void forgetRecovery(path)
  }

  function inspect(path: string, raw: string): void {
    const version = state()
    if (!getSettings().recoverUnsaved || !isAbsolutePath(path) || !version.canRecover) return
    const ticket = ++inspection
    void readRecovery(path).then((rec) => {
      if (!rec || ticket !== inspection || !sameFileVersion(version, state())) return
      if (rec.content === raw) {
        discard(path)
        return
      }
      pendingRecovery = rec
      showRecoveryBar()
    })
  }

  /** 只有正文编辑和成功写盘能更新草稿。加载、切档、解析结束都不能删除待恢复记录。 */
  function syncDirty(): void {
    reset()
    const version = state()
    if (!version.canRecover || !version.path || !isAbsolutePath(version.path)) return
    if (version.dirty) scheduleRecoveryWrite(version)
    else void forgetRecovery(version.path)
  }

  const unsubscribe = onContentChange(syncDirty)
  return { inspect, reset, discard, dispose: () => { unsubscribe(); reset() } }
}
