import type { ChangeDesc, EditorState, Extension, Transaction } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'

export interface CmSelection {
  readonly text: string
  from: number
  to: number
  rect: DOMRect
}

export const STRUCTURAL_KEYS = ['Enter', 'Backspace', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'] as const

export interface EditorialConfig {
  autoCharacterPairs: boolean
  showWhitespace: boolean
  /** 代码块编辑态显示行号（阅读态的行号在 mdastHtml 里，同一设置控制两边）。 */
  lineNumbers?: boolean
  /**
   * 选区变化回调：非空选区 → 给 {text, from, to, rect}；空选区/失焦 → null。
   * 给 rect 是因为只有 CM 自己知道选区的视口坐标（coordsAtPos），
   * 调用方（选区浮条）不该再去猜。
   */
  onSelectionChange?: (sel: CmSelection | null) => void
  /**
   * 兜底撤销：这个块的 CM 历史已经空了，块级操作还有可撤的时候调用。
   * 返回 true 表示真的撤掉了（调用方自己重绘）。
   */
  onUndoFallback?: () => boolean
  /**
   * 兜底重做：这份 CM 的重做历史已经空了，块级操作 / 切档快照还有
   * 可重放的时候调用。返回 true 表示真的重放了（调用方自己重绘）。
   */
  onRedoFallback?: () => boolean
  /**
   * 粘贴 HTML 时是否转成 Markdown（默认转）。
   * 代码块里要关掉：那里要的是代码原文，把网页的 `<pre>` 转成一个新围栏
   * 塞进已有围栏里，等于在代码里插了一段 Markdown。
   */
  pasteHtmlAsMarkdown?: boolean
  /** 返回 true = 处理了该结构键（阻止默认行为）。 */
  structuralKeymap?: Partial<Record<typeof STRUCTURAL_KEYS[number], (view: EditorView) => boolean>>
  /**
   * 大文件模式：文档可能几十 MB，逐键 `doc.toString()` 复制整篇会直接卡死。
   * 打开后 onChange 不再收到文本，只在每次变更时触发 onDocChanged（变更范围）；
   * 需要全文时（保存）调用方自己从 view.state.doc.toString() 取一次。
   *
   * 这是**性能**开关，不是「整篇一份 CM」的同义词——源码档也是整篇一份，
   * 但文档只有几十 KB，不该跟着一起关掉能力。能力见 wholeDocument。
   */
  largeDocument?: boolean
  /**
   * 这份 CM 里放的是**整个文档**，不是某一个块。
   *
   * 大文件档和源码档都是这样。整篇才能做的能力（查找高亮、跳到命中处）
   * 挂这个标记，而不是挂 largeDocument——后者是性能闸门，源码档不该被它连坐。
   *
   * 判据刻意不用「有 onDocChanged」：那是通知方式的选择，与这里无关，
   * 两者混在一起就会重演「源码档静默失去能力」。
   */
  wholeDocument?: boolean
  /**
   * 变更通知。整篇恢复时可从事务注解读取快照，不需要把正文转成字符串。
   *
   * 给了它就说明调用方要的是「变了」这个信号，不是整篇文本——整篇 toString 是
   * O(n) 复制，逐键调用会卡死。大文件与源码档都是整篇一份 CM，都走这条。
   */
  onDocChanged?: (changes: ChangeDesc, transactions: readonly Transaction[]) => void
  /**
   * 这块上次失焦时留下的状态。文档和 raw 一致才用，撤销栈因此能跨过切块。
   * 恢复时只搬正文、选区和历史字段，其余全部按本次挂法的
   * 扩展重建——直接拿整份旧 EditorState 会把上一次挂载的扩展（旧的
   * onChange / keymap / 语言闭包）原样接回来，新配置静默失效。
   */
  initialState?: EditorState
  /** 覆盖默认的 markdown 语法（mermaid 块换专用 StreamLanguage 高亮）。 */
  language?: Extension
}
