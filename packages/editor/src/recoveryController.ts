import { applyEncoding } from '@lector/core'
import { getSettings } from './settings.ts'
import { readRecovery, rememberRecovery, forgetRecovery, type Recovery } from './recovery.ts'
import { showToast } from './feedback.ts'
import { t } from './i18n.ts'
import { documentVersion, sameVersion } from './documentSession.ts'
import type { DocumentEditor } from './documentEditor.ts'
import { isAbsolutePath } from './paths.ts'

type RecoveryDeps = Pick<DocumentEditor, 'getSession' | 'isLarge' | 'restoreDraft' | 'draftText' | 'onContentChange'>

/** 每个窗口一份草稿控制器。只处理有磁盘身份的文档，使用与写盘相同的编码。 */
export function createRecoveryController({
  getSession, isLarge, restoreDraft, draftText, onContentChange,
}: RecoveryDeps) {
  let pendingRecovery: Recovery | null = null
  let recoveryBar: HTMLElement | null = null
  let recoveryTimer: number | null = null

  /** 输入停下来再记草稿：每敲一个字都写 IndexedDB，长文档会肉眼可见地卡。 */
  function scheduleRecoveryWrite(): void {
    if (recoveryTimer !== null) window.clearTimeout(recoveryTimer)
    const version = documentVersion(getSession())
    recoveryTimer = window.setTimeout(() => {
      recoveryTimer = null
      if (!sameVersion(version, getSession()) || !getSettings().recoverUnsaved) return
      const src = getSession().source
      // 大文件不写草稿，避免每次停顿都序列化几十 MB 的正文。
      if (isLarge()) return
      if (!getSession().dirty || !src || !isAbsolutePath(src.path)) return
      rememberRecovery(src.path, applyEncoding(src, draftText()))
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
    if (path === getSession().source?.path) reset()
    if (isAbsolutePath(path)) void forgetRecovery(path)
  }

  function inspect(path: string, raw: string): void {
    if (!getSettings().recoverUnsaved || !isAbsolutePath(path) || isLarge()) return
    const ticket = ++inspection
    const version = documentVersion(getSession())
    void readRecovery(path).then((rec) => {
      if (!rec || ticket !== inspection || !sameVersion(version, getSession())) return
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
    const { dirty, source } = getSession()
    if (!source || !isAbsolutePath(source.path) || isLarge()) return
    if (dirty) scheduleRecoveryWrite()
    else void forgetRecovery(source.path)
  }

  const unsubscribe = onContentChange(syncDirty)
  return { inspect, reset, discard, dispose: () => { unsubscribe(); reset() } }
}
