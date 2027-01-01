import type { ChangeDesc, Text } from '@codemirror/state'
import { toCmText, WholeDocumentText } from './sourceText.ts'

/** 挂载原文来自当前块表，磁盘基线来自最后一次成功写盘。两者都保留实际行尾。 */
export function createSourceSaveState(initial: string, diskRaw: string) {
  const body = new WholeDocumentText()
  let disk = toCmText(diskRaw)
  let dirty = initial !== diskRaw
  body.reset(initial)

  // 只有显式快照能单独改变行尾。编辑后撤回相同的 LF 正文时，仍要保留该快照。
  let rawAtDiskText = dirty && toCmText(initial).eq(disk) ? initial : diskRaw

  function restore(doc: Text, raw: string) {
    body.reset(raw)
    dirty = raw !== diskRaw
    rawAtDiskText = doc.eq(disk) ? raw : diskRaw
  }

  function edit(doc: Text, changes: ChangeDesc) {
    if (doc.eq(disk)) {
      // 撤回到原文后，下一笔输入不能继承已撤销的草稿行尾。
      body.reset(rawAtDiskText)
      dirty = rawAtDiskText !== diskRaw
    } else {
      body.update(changes)
      dirty = true
    }
  }

  function saveText(doc: Text): string {
    return dirty ? body.serialize(doc) : diskRaw
  }

  function markSaved(doc: Text, saved: string, sameRevision = false) {
    // 同版回执直接复用已写出的快照。跨修订时还需区分正文相同、行尾不同的草稿。
    disk = sameRevision ? doc : toCmText(saved)
    const sameText = sameRevision || doc.eq(disk)
    rawAtDiskText = !sameRevision && sameText ? saveText(doc) : saved
    diskRaw = saved
    dirty = !sameText || rawAtDiskText !== saved
    if (!dirty) body.reset(saved)
  }

  return {
    edit, restore, saveText, markSaved,
    editedText: (doc: Text) => body.serialize(doc),
    isDirty: () => dirty,
  }
}

export type SourceSaveState = ReturnType<typeof createSourceSaveState>
