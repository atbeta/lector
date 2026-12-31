/**
 * 有界撤销栈。
 *
 * 块级操作（删块、插段、勾选任务）不在 CodeMirror 的历史里：CM 每次只挂一个块，
 * 而删掉一整块、在块间插一段，是跨块的结构改动，一个块的 CM 表达不了。
 * 所以在编辑器之外自己记一份：每项是「怎么退回去」的闭包 + 一句给用户看的话。
 *
 * 记闭包而不是记快照：闭包能带上操作发生时的位置和对象身份，
 * 退回去时不必猜「当时它是第几块」。
 *
 * 每项还可带一个「怎么重放」的闭包（redo）：撤销把它挪到重做栈，重做再挪回来。
 * 没有 redo 的项是刻意降级——它的撤销会把整条重做链断开（撤错了比没的撤更糟）。
 */

export interface UndoEntry<Result = void> {
  /** 给用户看的回执，如「已恢复删除的块」。 */
  label: string
  /** 把这次操作退回去。执行前后由调用方负责重新渲染。 */
  undo: () => Result
  /** 把这次操作重放一遍（重做用）。执行前后由调用方负责重新渲染。 */
  redo?: () => Result
}

export interface UndoStack<Result = void> {
  /** 压入一次可撤销的操作。redo 是可选的重放闭包，能在撤销后原样再做一遍时给出。 */
  push(label: string, undo: () => Result, redo?: () => Result): void
  /** 成功才出栈。栈空或操作返回 false 时返回 null。 */
  undo(): UndoEntry<Result> | null
  /** 丢弃全部历史（换文档时用）。 */
  clear(): void
  /** 当前可撤销的次数。 */
  size(): number
}

/**
 * 建一个撤销栈。
 *
 * 上限默认 20：够覆盖「一路改下来发现改错了」的深度，
 * 又不会在长会话里攥住已经没人记得的旧块不放。
 */
export function createUndoStack<Result = void>(max = 20): UndoStack<Result> {
  const limit = Math.max(1, Math.floor(max))
  let entries: UndoEntry<Result>[] = []
  return {
    push(label, undo, redo) {
      // exactOptionalPropertyTypes：redo 缺席时整条字段不要挂上去
      entries.push(redo ? { label, undo, redo } : { label, undo })
      if (entries.length > limit) entries.shift()
    },
    undo() {
      const stack = entries
      const entry = stack.pop()
      if (!entry) return null
      if (entry.undo() !== false) return entry
      // CM 可能还要先撤回后续输入。保留这条记录供重试，但不能跨过 clear()。
      if (stack === entries) stack.push(entry)
      return null
    },
    clear() {
      entries = []
    },
    size() {
      return entries.length
    },
  }
}
