import { t } from './i18n.ts'
import { modShift } from './keys.ts'
import { createUndoStack, type UndoEntry } from './undoStack.ts'

export interface OperationHistoryHost {
  markDirty(): void
  render(): Promise<void>
  onUndo(label: string): void
  /** 取当前承载的存盘正文，重做前用它校验基线。 */
  wholeText(): string
  /** 切档快照交给当前承载还原。 */
  replaceWholeDocument?: (raw: string) => void
}

/** 结构操作与切档快照分别撤销，按实际撤销顺序共用一条重做链。 */
export function createOperationHistory({
  markDirty, render, onUndo, wholeText, replaceWholeDocument,
}: OperationHistoryHost) {
  /**
   * 块级撤销栈。
   *
   * 右键菜单能一键删掉整块，而 CodeMirror 的 undo 只管聚焦块内部——
   * 删完就没有后悔药了。对一个「文件是唯一真相」的产品来说这是不能留的风险，
   * 所以删除、插入、勾选都压栈，⌘Z（且不在编辑器里）时撤回。
   *
   * 每项是一个「怎么退回去」的闭包而不是快照：闭包带着操作发生时的位置和对象身份，
   * 退回去时不必猜「当时它是第几块」。
   *
   * 只压结构操作，不压文字编辑（那是 CM 的事）。栈上限 20，够用且不积内存。
   */
  const BLOCK_UNDO_MAX = 20
  const blockUndoStack = createUndoStack(BLOCK_UNDO_MAX)
  /**
   * 切档快照的体积上限：每条是一整篇正文，IR 档能开到 20MB，
   * 20 条快照就是几百 MB 内存。超过就不记——这一步撤销宁可没有。
   */
  const MODE_SNAPSHOT_MAX_CHARS = 1_000_000

  /**
   * 切档撤销栈：一条记录 = 「把整篇还原成切档前的那段正文」。
   *
   * 为什么不能只靠 CodeMirror 的历史：历史住在**某一份 EditorState** 里。
   * 聚焦块有自己的一份，源码档有自己的一份，两不相通——在 A 里改的字，
   * B 那份历史根本没见过。所以「切档后还能⌘Z」不可能从 CM 那里要来，
   * 只能在边界上自己存一份整篇快照。
   *
   * 颗粒度刻意做成「一次切档 = 一步撤销」：切档是个明确的心智边界，
   * 用户按 ⌘Z 期望的是「回到刚才那样」，而不是逐字倒放另一档里的输入。
   */
  const modeUndoStack = createUndoStack(BLOCK_UNDO_MAX)

  /**
   * 重做栈：撤销时弹出来的项带重放闭包就进这里，⌘⇧Z / Ctrl+Y 重放。
   *
   * 两条撤销栈共用**一条**重做栈——块级操作和切档快照的撤销顺序本来就是
   * 混在一起的（undoFallback 先块级后快照），重做也得按同一条时序回放，
   * 各记一份就会把「先撤的后重做」这个次序弄丢。
   *
   * source 记着这条是从哪条撤销栈来的：重做成功后要把同一条撤销闭包
   * 塞回它原来的栈，⌘Z 才能再次撤它。
   */
  interface RedoItem {
    label: string
    /** 原撤销闭包：重做成功后塞回来源栈，供下一次 ⌘Z。 */
    undo: () => void
    /** 重放这次操作。 */
    redo: () => void
    source: 'block' | 'mode'
  }
  const redoStack: RedoItem[] = []
  /**
   * 重做基线：上一次兜底撤销 / 重做落地后的整篇正文。
   *
   * 规则只有一条：**任何不是兜底撤销 / 重做的正文变化都让重做栈作废**。
   * 不靠事件接线，靠文本比对——打一个字、CM 自己撤销/重做、存盘换基线，
   * 哪条路进来的改动都会让 wholeText() 偏离基线。一次比对覆盖
   * 所有路径，包括根本没进撤销栈的那些：漏掉一次重做没关系（少一步），
   * 重放错了不行（拿旧闭包改写现在的正文，撞「磁盘字节不能误写」的红线）。
   */
  let redoBaseline: string | null = null

  /** 新动作落地，重做链作废（「新动作杀死重做」这条编辑器通例）。 */
  function invalidateRedo(): void {
    redoStack.length = 0
    redoBaseline = null
  }

  /**
   * 压一条块级撤销。所有**外部**压栈点都走它：压栈意味着文档刚被改过，
   * 重做链到此为止。redoFallback 内部把撤销项塞回栈的「再入栈」不走它——
   * 那是重放的记账动作，不是新改动，清了它重做就只剩一步。
   */
  function pushBlockUndo(label: string, undo: () => void, redo?: () => void): void {
    invalidateRedo()
    blockUndoStack.push(label, undo, redo)
  }

  /** 上一次兜底撤销 / 重做落地后的正文基线。 */
  function recordRedoBaseline(): void {
    redoBaseline = wholeText()
  }

  /**
   * 记下「切档前的整篇正文」，供切档后 ⌘Z 还原。
   *
   * @param before 切档前的整篇正文（原文形态）
   */
  function pushModeSwitchUndo(before: string): void {
    if (!replaceWholeDocument) return
    // 切档结算意味着正文刚换过一段：同压栈通例，重做链到此为止。
    invalidateRedo()
    // 超上限不记这一条还不够，必须清栈：留着更早的快照，下一次 ⌘Z 会把
    // 更早的正文盖到这段没有留下快照的新编辑上——等于用旧内容改写文件。
    if (before.length > MODE_SNAPSHOT_MAX_CHARS) {
      modeUndoStack.clear()
      return
    }
    // 重做的目标是「撤销这一刻的正文」：撤销闭包动手覆盖之前先把它存下来。
    // 压栈时拿不到——那时用户还没撤，正文可能还要继续被改。
    let redoText = ''
    modeUndoStack.push(
      t('menuUndoModeSwitch', { redoKey: modShift('Z') }),
      () => {
        redoText = wholeText()
        replaceWholeDocument(before)
      },
      () => replaceWholeDocument(redoText),
    )
  }

  /** 撤销跑完后记账：能重放就进重做栈，没有重放闭包则整条重做链断掉。 */
  function afterFallbackUndo(entry: UndoEntry, source: 'block' | 'mode'): void {
    if (entry.redo) redoStack.push({ label: entry.label, undo: entry.undo, redo: entry.redo, source })
    else invalidateRedo()
    recordRedoBaseline()
  }

  /** 弹一条切档撤销；没有就返回 false，让 ⌘Z 回到正常路径。 */
  function undoModeSwitch(): boolean {
    const entry = modeUndoStack.undo()
    if (entry === null) return false
    afterFallbackUndo(entry, 'mode')
    onUndo(entry.label)
    return true
  }

  /** 弹一次撤销并重绘；没有可撤的就返回 false，让 ⌘Z 回到正常路径。 */
  function undoBlockOp(): boolean {
    const entry = blockUndoStack.undo()
    if (entry === null) return false
    afterFallbackUndo(entry, 'block')
    markDirty()
    render()
    onUndo(entry.label)
    return true
  }

  /**
   * 兜底重做：重放最近一次被撤掉的操作。
   *
   * 先做基线比对再动栈——撤销之后正文被改过（打字、CM 自己的撤销/重做、
   * 存盘换基线……任何一条路径都算），整条重做链作废。这是「漏掉一步重做
   * 可以接受、拿旧闭包改错正文不能接受」的那一侧。
   *
   * 重放成功后把同一条撤销闭包塞回它原来的栈，⌘Z 就又撤得动它；
   * 因此这里是先 pop 再决定塞回哪条栈（source 记的就是来路）。
   */
  function redoFallback(): boolean {
    const item = redoStack.pop()
    if (!item) return false
    if (wholeText() !== redoBaseline) {
      invalidateRedo()
      return false
    }
    item.redo()
    if (item.source === 'mode') modeUndoStack.push(item.label, item.undo, item.redo)
    else {
      blockUndoStack.push(item.label, item.undo, item.redo)
      // 块级重放改了块表：与 undoBlockOp 同一个收尾，标脏 + 重绘。
      markDirty()
      render()
    }
    recordRedoBaseline()
    return true
  }

  /**
   * 换文档 / 关文档：两条撤销栈都属于上一篇。
   * 留着的话，打开 B 之后按 ⌘Z 会把 A 的整篇正文 replaceWholeDocument 进 B，
   * 脏标记一翻，⌘S 就把 A 写进了 B 的文件。
   */
  function clearUndo(): void {
    blockUndoStack.clear()
    modeUndoStack.clear()
    invalidateRedo()
  }

  /**
   * 块级撤销项只对「记录时的那张块表」有效：闭包里记着旧块的对象与下标。
   * 块表重建（整篇重解析 / 切档快照落回块档）之后它们指向不存在的块，
   * 必须丢掉——撤错了比没的撤更糟（核心红线：磁盘字节不能被误写）。
   *
   * 重做栈同理会指着旧块，块级来源的重放项一并丢掉；切档快照的重放项
   * 只需要 replaceWholeDocument（整篇换正文），与块表身份无关，保留。
   */
  function discardBlockOps(): void {
    blockUndoStack.clear()
    for (let i = redoStack.length - 1; i >= 0; i--) {
      if (redoStack[i]!.source === 'block') redoStack.splice(i, 1)
    }
  }

  return {
    pushUndo: pushBlockUndo, undoBlockOp, pushModeSwitchUndo, undoModeSwitch,
    redoFallback, clearUndo, discardBlockOps,
  }
}
