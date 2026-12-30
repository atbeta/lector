import { sameFileVersion, type FileState } from './documentFile.ts'
import { isAbsolutePath } from './paths.ts'

interface BindingDeps {
  state(): FileState
  io: Pick<typeof import('@lector/shell-web'), 'detectEnv' | 'bindDocument'>
  onError(error: unknown): void
}

/** 路径登记、图片目录与监听器由壳一次切换。保存也要等同一队列里的回滚结束。 */
export function createFileBinding({ state, io, onError }: BindingDeps) {
  let pending: Promise<void> | null = null

  function bind(path: string | null) {
    const untitled = path !== null && !isAbsolutePath(path)
    return io.bindDocument(untitled ? null : path, untitled)
  }

  async function replace(
    version: FileState, path: string | null, isLatest: () => boolean, commit: () => void,
  ): Promise<void> {
    // 只认离开时确认过的那一版，不能在等待后重新取一份当作已确认。
    const current = () => {
      const now = state()
      return isLatest() && sameFileVersion(version, now) && !now.saving
    }
    if (io.detectEnv() !== 'shell') {
      if (current()) commit()
      return
    }
    async function run() {
      if (!current()) return
      try {
        if (!(await bind(path))) return
        if (!current()) {
          // 输入或另一次打开使本次请求失效。先恢复屏幕上的路径，再放行下一笔操作。
          if (!(await bind(state().path))) onError(new Error('Document binding rollback rejected'))
          return
        }
      } catch (err) {
        onError(err)
        return
      }
      commit()
    }

    const done = pending ? pending.then(run, run) : run()
    pending = done
    try {
      await done
    } finally {
      if (pending === done) pending = null
    }
  }

  return { replace, pending: () => pending }
}
