import { applyEncoding } from '@lector/core'
import type { SaveResult } from '@lector/shell-web'
import type { DocumentEditor } from './documentEditor.ts'
import { chooseConflict } from './dialog.ts'
import { showToast } from './feedback.ts'
import { t } from './i18n.ts'
import { baseName, isAbsolutePath } from './paths.ts'

interface SaveDeps {
  editor: Pick<DocumentEditor, 'getSession' | 'captureSave' | 'markSaved' | 'setSaving'>
  io: Pick<typeof import('@lector/shell-web'), 'detectEnv' | 'pickSavePath' | 'save'>
  pendingBinding(): Promise<void> | null
  renderStatus(): void
  reloadFromDisk(): Promise<void>
  onSaved(previousPath: string, path: string): void
}

/** 同一会话串行写盘。排到队首再取快照和 mtime，重复保存干净版本不发第二次 IO。 */
export function createDocumentSave({ editor, io, pendingBinding, renderStatus, reloadFromDisk, onSaved }: SaveDeps) {
  let tail: { sessionId: number; done: Promise<boolean> } | null = null

  function enqueue(saveAs: boolean, force: boolean): Promise<boolean> {
    const { sessionId } = editor.getSession()
    const run = () => write(sessionId, saveAs, force)
    const done = tail?.sessionId === sessionId ? tail.done.then(run, run) : run()
    tail = { sessionId, done }
    const release = () => {
      if (tail?.done === done) tail = null
    }
    void done.then(release, release)
    return done
  }

  /** true 表示当前会话已经可以安全离开，旧版写入成功但有新编辑时仍返回 false。 */
  async function write(sessionId: number, saveAs: boolean, force: boolean): Promise<boolean> {
    const current = () => editor.getSession().sessionId === sessionId
    const { source, dirty } = editor.getSession()
    if (!current() || !source) return false
    const absolute = isAbsolutePath(source.path)
    if (!saveAs && !force && !dirty && absolute) return true

    let path = source.path
    if (io.detectEnv() === 'shell' && (saveAs || !absolute)) {
      try {
        const target = await io.pickSavePath(baseName(path) || t('untitledName'))
        if (!target || !current()) return false
        path = target
      } catch (err) {
        console.error('[lector] save-as dialog', err)
        return false
      }
    }
    // 另存为的系统对话框已确认覆盖。新文档首次普通保存仍走冲突检测。
    const snapshot = editor.captureSave()
    const content = applyEncoding(source, snapshot.text)
    const mtime = path === source.path && !saveAs ? source.mtimeMs : 0
    let overwrite = force || saveAs
    while (current()) {
      // 文件选择或冲突对话框返回时，旧会话可能正在换绑，不能再把壳切回旧路径。
      let pending = pendingBinding()
      while (pending) {
        await pending
        if (!current()) return false
        pending = pendingBinding()
      }
      let result: SaveResult
      editor.setSaving(true)
      renderStatus()
      try {
        result = await io.save(path, content, mtime, overwrite)
      } catch (err) {
        if (current()) {
          showToast(err === 'document_in_use' ? t('saveTargetInUse') : `${t('saveFailed')}：${String(err)}`)
        }
        return false
      } finally {
        if (current()) {
          editor.setSaving(false)
          renderStatus()
        }
      }
      if (!current()) return false
      if (result.conflict && !overwrite) {
        const choice = await chooseConflict()
        if (!current()) return false
        if (choice === 'reload' && path === source.path) await reloadFromDisk()
        if (choice !== 'overwrite') return false
        overwrite = true
        continue
      }
      if (!result.ok) {
        showToast(t('saveFailed'))
        return false
      }
      const clean = editor.markSaved(snapshot, path, result.current_mtime_ms)
      onSaved(source.path, path)
      renderStatus()
      if (saveAs && clean) showToast(t('saved'))
      return clean
    }
    return false
  }

  return {
    persistToDisk: (force = false) => enqueue(false, force),
    saveAsFlow: () => enqueue(io.detectEnv() === 'shell', false),
  }
}
