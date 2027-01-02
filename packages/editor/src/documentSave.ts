import type { SaveResult } from '@lector/shell-web'
import { sameBaseline, sameFileVersion, type FileDocument, type FileState, type FileWrite } from './documentFile.ts'
import { chooseConflict } from './dialog.ts'
import { showToast } from './feedback.ts'
import { t } from './i18n.ts'
import { baseName, isAbsolutePath } from './paths.ts'

interface SaveDeps {
  doc: Pick<FileDocument, 'state' | 'captureSave'>
  io: Pick<typeof import('@lector/shell-web'), 'detectEnv' | 'pickSavePath' | 'save'>
  pendingBinding(): Promise<void> | null
  reloadFromDisk(): Promise<void>
  onSaved(previousPath: string, path: string): void
}

/** 同一会话串行写盘。排到队首再取快照和 mtime，重复保存干净版本不发第二次 IO。 */
export function createDocumentSave({ doc, io, pendingBinding, reloadFromDisk, onSaved }: SaveDeps) {
  let tail: { sessionId: number; done: Promise<void> } | null = null

  async function enqueue(saveAs: boolean, force: boolean): Promise<boolean> {
    const { sessionId } = doc.state()
    // 结算焦点和“保存中”通知都能同步触发下一次保存，必须在开始取快照之前占好队位。
    const previous = tail?.sessionId === sessionId ? tail.done : null
    let release!: () => void
    const done = new Promise<void>(resolve => { release = resolve })
    tail = { sessionId, done }
    try {
      if (previous) await previous
      return await write(sessionId, saveAs, force)
    } finally {
      if (tail?.done === done) tail = null
      release()
    }
  }

  /** true 表示当前会话已经可以安全离开，旧版写入成功但有新编辑时仍返回 false。 */
  async function write(sessionId: number, saveAs: boolean, force: boolean): Promise<boolean> {
    const initial = doc.state()
    if (initial.sessionId !== sessionId || !initial.path) return false
    const current = () => sameBaseline(initial, doc.state())
    const absolute = isAbsolutePath(initial.path)
    if (!saveAs && !force && !initial.dirty && absolute) return true

    let path = initial.path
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
    let snapshot: FileWrite | null = null
    let overwrite = force || saveAs
    while (current()) {
      // 文件选择或冲突对话框返回时，旧会话可能正在换绑，不能再把壳切回旧路径。
      let pending = pendingBinding()
      while (pending) {
        await pending
        if (!current()) return false
        pending = pendingBinding()
      }
      // 换绑完成后再取正文。冲突确认后重试沿用同一份快照。
      snapshot ??= doc.captureSave()
      if (!snapshot) return false
      const mtime = path === snapshot.path && !saveAs ? snapshot.mtimeMs : 0
      let result: SaveResult | null
      let clean: FileState | undefined
      try {
        snapshot.setSaving(true)
        if (!current()) return false
        result = await writeFile(path, snapshot.content, mtime, overwrite, current)
        if (!result || !current()) return false
        if (result.ok) {
          const outcome = snapshot.commit(path, result.current_mtime_ms)
          if (outcome === 'stale') return false
          if (outcome === 'clean') clean = doc.state()
          onSaved(snapshot.path, path)
        }
      } finally {
        // 状态行结束“保存中”时必须已经能看到回执更新后的基线和脏标记。
        snapshot.setSaving(false)
      }
      // 文件更名与保存结束的订阅者可能再次编辑或重开。只有刚提交的干净版本能安全离开。
      if (result.ok) {
        const now = doc.state()
        if (!clean || now.dirty || !sameFileVersion(clean, now)) return false
        if (saveAs) showToast(t('saved'))
        return true
      }
      if (!current()) return false
      if (result.conflict && !overwrite) {
        const choice = await chooseConflict()
        if (!current()) return false
        if (choice === 'reload' && path === snapshot.path) await reloadFromDisk()
        if (choice !== 'overwrite') return false
        overwrite = true
        continue
      }
      showToast(t('saveFailed'))
      return false
    }
    return false
  }

  // 只在 IO 边界处理写盘异常，避免把提交回执或刷新界面的异常误报为磁盘错误。
  async function writeFile(
    path: string, content: string, mtime: number, overwrite: boolean, current: () => boolean,
  ): Promise<SaveResult | null> {
    try {
      return await io.save(path, content, mtime, overwrite)
    } catch (err) {
      if (current()) {
        showToast(err === 'document_in_use' ? t('saveTargetInUse') : `${t('saveFailed')}：${String(err)}`)
      }
      return null
    }
  }

  return {
    persistToDisk: (force = false) => enqueue(false, force),
    saveAsFlow: () => enqueue(io.detectEnv() === 'shell', false),
  }
}
