import type { FindMatch } from './findMatch.ts'
import { inspectDocument, projectedTooLarge } from './largeDocumentPolicy.ts'
import { mountLargeEditor } from './largeEditor.ts'
import { createLargeSaveState } from './largeSaveState.ts'
import { createLargeWordCount } from './largeWordCount.ts'

export {
  HARD_MAX_BYTES, MAX_BLOCK_RUN, MAX_IR_BLOCKS, precheckTooLarge, projectBlockCount, projectedTooLarge, scanText,
} from './largeDocumentPolicy.ts'
export { countLargeWords } from './largeWordCount.ts'

interface LargeDocumentDeps {
  contentEl: HTMLElement
  getSourceText(): string
  onDirty(): void
  onScroll(): void
  onWordsReady?(): void
}

/** 预检和首屏投影先确定是否锁定源码档。普通长文也能单独使用后台统计。 */
export function createLargeDocument({ contentEl, getSourceText, onDirty, onScroll, onWordsReady }: LargeDocumentDeps) {
  const words = createLargeWordCount(onWordsReady)
  const empty = { bytes: 0, totalLines: 0, large: false }
  let info = empty
  let mounted: {
    editor: ReturnType<typeof mountLargeEditor>
    save: ReturnType<typeof createLargeSaveState>
  } | undefined

  function destroy() {
    words.reset()
    const previous = mounted
    mounted = undefined
    info = empty
    previous?.editor.destroy()
  }

  /** 先用原始字节数和连续行数预检，再按正文的首屏密度投影。超预算时不交出块表和解析器。 */
  function prepareOpen<T extends { headBlocks: number; covered: number }>(
    text: string, bytes: number, beginOpen: (text: string) => T,
  ): T | null {
    if (info !== empty) destroy()
    const inspected = inspectDocument(text, bytes)
    info = inspected
    if (inspected.large) return null
    const head = beginOpen(text)
    inspected.large = projectedTooLarge(head.headBlocks, head.covered, text.length)
    return inspected.large ? null : head
  }

  function mountLargeDocument() {
    // 重复挂载不能覆盖未保存的输入或截断当前撤销栈。
    if (!info.large || mounted) return
    const text = getSourceText()
    const save = createLargeSaveState(text)
    const editor = mountLargeEditor({
      contentEl, text, bytes: info.bytes, totalLines: info.totalLines, onScroll,
      onDocChanged(changes) {
        save.changed(changes)
        onDirty()
      },
    })
    mounted = { editor, save }
    words.start(text)
  }

  function saveText(): string {
    const disk = getSourceText()
    return mounted ? mounted.save.saveText(mounted.editor.view.state.doc, disk) : disk
  }

  function markSaved(sameRevision: boolean, saved = getSourceText()) {
    if (mounted) mounted.save.markSaved(mounted.editor.view.state.doc, saved, sameRevision)
  }

  return {
    prepareOpen, mountLargeDocument, destroy, saveText, markSaved,
    beginWordCount: () => words.start(getSourceText()),
    largeText: () => mounted?.editor.view.state.doc.toString() ?? getSourceText(),
    isActive: () => info.large,
    isDirty: () => mounted?.save.isDirty() ?? false,
    getView: () => mounted?.editor.view ?? null,
    getInfo: () => ({ bytes: info.bytes, totalLines: info.totalLines, words: words.read() }),
    revealFind: (hits: FindMatch[], current: number, scroll?: boolean) => mounted?.editor.applyFind(hits, current, scroll),
    clearFind: () => mounted?.editor.clearFind(),
  }
}
