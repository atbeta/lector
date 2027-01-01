import type { ChangeDesc, Text } from '@codemirror/state'
import { WholeDocumentText } from './sourceText.ts'

/** 每次挂载独立维护混合行尾映射。磁盘正文由会话持有，逐键只记录变更范围。 */
export function createLargeSaveState(initial: string) {
  const body = new WholeDocumentText()
  body.reset(initial)
  let dirty = false

  function changed(changes: ChangeDesc) {
    body.update(changes)
    dirty = true
  }

  function saveText(doc: Text, disk: string): string {
    return dirty ? body.serialize(doc) : disk
  }

  function markSaved(doc: Text, saved: string, sameRevision: boolean) {
    // 同版回执不用取全文。若写盘期间继续输入，只有内容回到已写快照才可重置行尾映射。
    dirty = !sameRevision && body.serialize(doc) !== saved
    if (!dirty) body.reset(saved)
  }

  return { changed, saveText, markSaved, isDirty: () => dirty }
}
