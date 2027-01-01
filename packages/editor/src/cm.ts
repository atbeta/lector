import { EditorView } from '@codemirror/view'
import type { EditorialConfig } from './cmConfig.ts'
import { editorExtensions } from './cmExtensions.ts'
import { applyFindHits, clearFindHits } from './cmFind.ts'
import { remountState } from './cmHistory.ts'
import { createCmLifecycle } from './cmLifecycle.ts'
import type { FindMatch } from './findMatch.ts'

export type { EditorialConfig } from './cmConfig.ts'
export { formatSelection } from './cmCommands.ts'
export { remountState, reusableHistory } from './cmHistory.ts'

export interface CmHandle {
  view: EditorView
  destroy: () => void
  applyFind: (hits: FindMatch[], current: number, scroll?: boolean) => void
  clearFind: () => void
}

/** 每次挂载都使用新的扩展和回调。旧状态只交给历史恢复，避免监听器串起历次挂载。 */
export function mountEditor(
  host: HTMLElement,
  doc: string,
  onChange: (text: string) => void,
  { initialState, ...config }: EditorialConfig,
): CmHandle {
  const lifetime = createCmLifecycle(config, onChange)
  const extensions = editorExtensions(config, lifetime.update, lifetime.deferHistory)
  const state = remountState(initialState, doc, extensions)
  const view = new EditorView({ parent: host, state })
  return {
    view,
    destroy() {
      if (lifetime.disposed) return
      lifetime.dispose()
      view.destroy()
    },
    applyFind(hits, current, scroll) {
      if (!lifetime.disposed && config.wholeDocument) applyFindHits(view, hits, current, scroll)
    },
    clearFind() {
      if (!lifetime.disposed && config.wholeDocument) clearFindHits(view)
    },
  }
}
