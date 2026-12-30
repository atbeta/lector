import { defaultKeymap, history, historyField, historyKeymap, undoDepth, redoDepth, redo as cmRedo } from '@codemirror/commands'
import { markdown } from '@codemirror/lang-markdown'
import { languages } from '@codemirror/language-data'
import { keymap, lineNumbers, EditorView, highlightWhitespace } from '@codemirror/view'
import { closeBrackets, closeBracketsKeymap } from '@codemirror/autocomplete'
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language'
import { tags } from '@lezer/highlight'
import { EditorState, Prec, type ChangeDesc, type Extension } from '@codemirror/state'
import { htmlToMarkdown } from '@lector/core'
import { expandFence, linkifyPastedUrl, toggleWrap } from './wrap.ts'
import { toCmText } from './sourceText.ts'
import { isMacLike } from './keys.ts'
import { applyFindHits, clearFindHits, findHitField } from './cmFind.ts'
import type { FindMatch } from './findMatch.ts'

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
  onSelectionChange?: (
    sel: { text: string; from: number; to: number; rect: DOMRect } | null,
  ) => void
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
  structuralKeymap?: {
    Enter?: (view: EditorView) => boolean
    Backspace?: (view: EditorView) => boolean
    ArrowUp?: (view: EditorView) => boolean
    ArrowDown?: (view: EditorView) => boolean
    ArrowLeft?: (view: EditorView) => boolean
    ArrowRight?: (view: EditorView) => boolean
  }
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
   * 变更通知（不含文本）。
   *
   * 给了它就说明调用方要的是「变了」这个信号，不是整篇文本——整篇 toString 是
   * O(n) 复制，逐键调用会卡死。大文件与源码档都是整篇一份 CM，都走这条。
   */
  onDocChanged?: (changes: ChangeDesc) => void
  /**
   * 这块上次失焦时留下的状态。文档和 raw 一致才用，撤销栈因此能跨过切块。
   * 恢复时用 fromJSON 只搬正文、选区和历史字段，其余全部按本次挂法的
   * 扩展重建——直接拿整份旧 EditorState 会把上一次挂载的扩展（旧的
   * onChange / keymap / 语言闭包）原样接回来，新配置静默失效。
   */
  initialState?: EditorState
  /** 覆盖默认的 markdown 语法（mermaid 块换专用 StreamLanguage 高亮）。 */
  language?: Extension
}

export interface CmHandle {
  view: EditorView
  destroy: () => void
  applyFind: (hits: FindMatch[], current: number) => void
  clearFind: () => void
}

/** 比较时忽略空白：只看「转出来的是不是还是那堆字」。 */
function sameIgnoringSpace(a: string, b: string): boolean {
  return a.replace(/\s+/g, ' ').trim() === b.replace(/\s+/g, ' ').trim()
}

/**
 * 粘贴：剪贴板里带 HTML 就转成 Markdown 再插入。
 *
 * 为什么要管这件事——浏览器的 `text/plain` 只留文字，加粗、链接、清单、表格全丢，
 * 而本产品的文件就是 Markdown。粘贴是「顺手能改」的第一入口，不该是纯文本漏斗。
 *
 * 走正常的 dispatch（`userEvent: 'input.paste'`）：这次粘贴和手打的字一样进
 * CM 的撤销链，所以块内 ⌘Z 能把它整段撤回，不需要另做一套。
 *
 * 返回 false = 交回 CM 的原生粘贴。转换没带来任何增益（或转不出东西）时不要自作主张。
 */
function pasteAsMarkdown(event: ClipboardEvent, view: EditorView, enabled: boolean): boolean {
  if (!enabled) return false
  const data = event.clipboardData
  if (!data) return false
  const sel = view.state.selection.main
  const plain = data.getData('text/plain')
  // 选中文字粘贴 URL 优先于 HTML 转换：浏览器复制链接常顺带 text/html，但用户意图是给选词加链。
  if (sel.from !== sel.to && plain) {
    const selected = view.state.doc.sliceString(sel.from, sel.to)
    const linked = linkifyPastedUrl(selected, plain)
    if (linked) {
      view.dispatch({
        changes: { from: sel.from, to: sel.to, insert: linked },
        selection: { anchor: sel.from + linked.length },
        scrollIntoView: true,
        userEvent: 'input.paste',
      })
      event.preventDefault()
      return true
    }
  }
  const html = data.getData('text/html')
  if (!html) return false
  const markdown = htmlToMarkdown(html)
  if (!markdown) return false
  // 转出来跟纯文本一模一样，说明这段 HTML 没有 Markdown 能表达的结构
  if (plain && sameIgnoringSpace(markdown, plain)) return false
  view.dispatch({
    changes: { from: sel.from, to: sel.to, insert: markdown },
    selection: { anchor: sel.from + markdown.length },
    scrollIntoView: true,
    userEvent: 'input.paste',
  })
  event.preventDefault()
  return true
}

// 代码高亮映射 NoteFast token（低饱和），用 CSS 变量取色以适配深浅主题。
const syntaxHigh = syntaxHighlighting(
  HighlightStyle.define([
    { tag: tags.keyword, color: 'rgb(var(--code-keyword))', fontWeight: '500' },
    { tag: [tags.string, tags.attributeValue], color: 'rgb(var(--code-string))' },
    { tag: [tags.comment, tags.blockComment], color: 'rgb(var(--code-comment))', fontStyle: 'italic' },
    { tag: [tags.number, tags.bool, tags.null], color: 'rgb(var(--code-number))' },
    { tag: tags.heading, color: 'inherit', fontWeight: '650' },
    { tag: tags.strong, fontWeight: '600' },
    { tag: tags.emphasis, fontStyle: 'italic' },
    { tag: tags.link, color: 'inherit', textDecoration: 'underline' },
    { tag: tags.url, color: 'rgb(var(--muted-foreground))' },
    { tag: [tags.meta, tags.processingInstruction], color: 'rgb(var(--muted-foreground))' },
  ]),
)

/**
 * 挂一个「裸 CodeMirror 6」到容器，文档 = 该块 raw。
 * 禁止任何 Decoration.replace widget——只编源码。语法高亮走 markdown() + token 色，安全。
 */
/** 对当前选区套用行内格式。⌘B/⌘I/⌘E/⌘K 与选区浮条共用这一份实现。 */
function applyWrap(view: EditorView, left: string, right?: string, placeholder?: string): void {
  const { state } = view
  const sel = state.selection.main
  const r = toggleWrap(state.doc.toString(), sel.from, sel.to, { left, right, placeholder })
  view.dispatch({
    changes: { from: 0, to: state.doc.length, insert: r.text },
    selection: { anchor: r.selection.from, head: r.selection.to },
    scrollIntoView: true,
    userEvent: 'input',
  })
}

/** 选区浮条用：套用指定行内格式（与快捷键同一套实现，不另抄一份）。 */
export function formatSelection(
  view: EditorView,
  kind: 'bold' | 'italic' | 'code' | 'link',
): void {
  if (kind === 'bold') applyWrap(view, '**')
  else if (kind === 'italic') applyWrap(view, '*')
  else if (kind === 'code') applyWrap(view, '`')
  else applyWrap(view, '[', undefined, 'url')
}

function lineNumberExt(on: boolean | undefined): Extension {
  return on ? lineNumbers() : []
}

function whitespaceExt(on: boolean): Extension {
  return on ? highlightWhitespace() : []
}

function pairsExt(on: boolean): Extension {
  return on ? [closeBrackets(), keymap.of(closeBracketsKeymap)] : []
}

/**
 * 原文还和这份状态一致，才把撤销栈装回去。外面改过 raw 就丢掉。
 *
 * 按 CM 的切行口径比（toCmText）：磁盘原文的 CRLF / 混合换行在装载时
 * 已被规整，直接比字符串会让混合换行文件永远接不回历史。
 */
export function reusableHistory(saved: EditorState | undefined, raw: string): EditorState | undefined {
  if (!saved || !saved.doc.eq(toCmText(raw))) return undefined
  return saved
}

/**
 * 把上次留下的 EditorState 搬进本次挂法：正文、选区、撤销历史原样保留，
 * 其余（keymap、语言、更新监听、查找字段……）全部用本次的 extensions 重建。
 *
 * 为什么不能直接用整份旧 state 建 view：状态里冻着上一次挂载的扩展，
 * onChange / structuralKeymap 这类闭包都还指向旧的那一轮，新配置永远不生效。
 *
 * 重建失败（历史字段不在旧状态里、JSON 对不上）就退化成全新状态——
 * 丢一条撤销记录好过把编辑器挂死（非核心能力可以降级，不能阻塞编辑）。
 */
export function remountState(saved: EditorState, doc: string, extensions: Extension): EditorState {
  try {
    return EditorState.fromJSON(saved.toJSON({ history: historyField }), { extensions }, {
      history: historyField,
    })
  } catch {
    return EditorState.create({ doc, extensions })
  }
}

export function mountEditor(
  host: HTMLElement,
  doc: string,
  onChange: (text: string) => void,
  config: EditorialConfig,
): CmHandle {
  let disposed = false
  // 兜底操作可能重建块表，要等当前键盘事件结束。切档、换文件后旧按键也随视图失效。
  function deferHistory(action: (() => boolean) | undefined): void {
    if (!action) return
    window.setTimeout(() => {
      if (!disposed) action()
    }, 0)
  }

  /**
   * 兜底重做的公共入口（Mod-Shift-z / Mod-y 共用）。
   *
   * CM 自己的重做栈还有东西就**自己放**——不要指望 historyKeymap 接走：
   * 它的 ⇧⌘Z 只在 mac 注册（`{ key: "Mod-y", mac: "Mod-Shift-z" }`）、
   * Ctrl+Shift+Z 只在 Linux 注册（`{ linux: "Ctrl-Shift-z" }`），
   * **Windows 只有 Ctrl+Y**。让位的结果就是 Windows 上 Ctrl+Shift+Z 彻底没反应
   * （用户实测：撤销之后按 ⇧ 组合键，一个字都不回来）。
   *
   * 见底了才推迟到键盘事件走完后调 onRedoFallback。推迟的理由同 Mod-z：
   * 重放可能拆掉当前聚焦的块或重建块表，中途销毁 CM 会让它在已拆掉的 DOM 上继续跑。
   */
  function redoFallback(view: EditorView): boolean {
    if (redoDepth(view.state) > 0) return cmRedo(view)
    deferHistory(config.onRedoFallback)
    return true
  }

  const extensions: Extension[] = [
    // codeLanguages：围栏内代码按 info string（```ts / ```python…）挂对应语言的
    // 解析器，编辑态与阅读态（Prism）同一覆盖面。language-data 按需懒加载，
    // 只有真正聚焦到某语言的块才会载入那个解析器；token 色走下面的 syntaxHigh，
    // 与阅读态同一套 --code-* 变量。
    config.language ?? markdown({ codeLanguages: languages }),
    // 代码块编辑态行号：与阅读态 gutter 同一设置开关（focusedBlock 传入）
    lineNumberExt(config.lineNumbers),
    history(),
    keymap.of([...defaultKeymap, ...historyKeymap]),
    EditorView.lineWrapping,
    syntaxHigh,
    EditorView.updateListener.of((update) => {
      if (update.docChanged) {
        // 谁给了 onDocChanged 谁就只要「变了」这个信号：整篇 toString 是 O(n) 复制，
        // 逐键调用会卡死（大文件、源码档都是整篇一份 CM）。
        if (config.onDocChanged) config.onDocChanged(update.changes.desc)
        // largeDocument 模式下不给全文：那条路的前提就是逐键不复制整篇。
        else if (!config.largeDocument) onChange(update.state.doc.toString())
      }
      if (config.onSelectionChange && (update.selectionSet || update.docChanged || update.focusChanged)) {
        reportSelection(update.view)
      }
    }),
    EditorView.domEventHandlers({
      paste: (event, view) => pasteAsMarkdown(event, view, config.pasteHtmlAsMarkdown !== false),
    }),
    ...(config.wholeDocument ? [findHitField] : []),
    EditorView.theme({
      '&': {
        fontSize: 'inherit',
        fontFamily: 'inherit',
        backgroundColor: 'transparent',
        color: 'inherit',
      },
      '.cm-content': { padding: '0', caretColor: 'rgb(var(--foreground))', fontFamily: 'inherit' },
      '.cm-line': { padding: '0' },
      '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'rgb(var(--foreground))' },
      '.cm-selectionBackground, ::selection': { backgroundColor: 'var(--selection)' },
      '&.cm-focused .cm-selectionBackground': { backgroundColor: 'var(--selection)' },
      '.cm-gutters': { display: 'none' },
      '.cm-activeLine': { backgroundColor: 'transparent' },
      '&.cm-focused': { outline: 'none' },
      '.cm-selectionMatch': { backgroundColor: 'transparent' },
    }),
  ]
  extensions.push(pairsExt(config.autoCharacterPairs), whitespaceExt(config.showWhitespace))
  // 行内格式快捷键：⌘B 粗体 / ⌘I 斜体 / ⌘E 行内代码 / ⌘K 链接。
  //
  // 这是「顺手能改」的核心：没有它，读者想加粗一个词就得手打四个星号、
  // 想加链接就得记住 `[]()` 的顺序。参考 notefast 的 keymap，但只取纯格式部分
  // （它的 ⌘Enter 续写、选区气泡问 AI 属于 AI 能力，本项目不做）。
  //
  // 用 Prec.high：lang-markdown 自带的 keymap 里有同键位（如 ⌘E 在某些编辑器里
  // 是「行内代码」），要先于它执行。
  const wrapKey = (left: string, right?: string, placeholder?: string) => (view: EditorView) => {
    applyWrap(view, left, right, placeholder)
    return true
  }

  extensions.push(
    Prec.high(
      keymap.of([
        { key: 'Mod-b', preventDefault: true, run: wrapKey('**') },
        { key: 'Mod-i', preventDefault: true, run: wrapKey('*') },
        { key: 'Mod-e', preventDefault: true, run: wrapKey('`') },
        // 中文输入法下 ⌘K 不冲突；链接一律给 url 占位
        { key: 'Mod-k', preventDefault: true, run: wrapKey('[', undefined, 'url') },
        {
          key: 'Mod-z',
          run: (view) => {
            // 块内打字是 CM 自己的历史，先让它走
            if (undoDepth(view.state) > 0) return false
            // 历史见底了才轮到块级撤销：刚插入的空段落、上一次删掉的块、勾错的任务。
            // 没有这一条，用户在空块里按 ⌘Z 会「什么都没发生」——插入的段落撤不掉。
            // 其中也包括「切档前的整篇」：撤销历史住在各自的 EditorState 里，
            // 换一档就看不到上一档的输入，只能在切档边界上留快照（见 pushModeSwitchUndo）。
            //
            // 必须等这一记键盘事件走完再动手：撤掉的可能正是当前聚焦的这个块，
            // 中途销毁 CM 会让它继续在自己已经被拆掉的 DOM 上跑。
            deferHistory(config.onUndoFallback)
            return true
          },
        },
        {
          key: 'Mod-Shift-z',
          run: (view) => redoFallback(view),
        },
        {
          // 非 mac 平台的重做多按 Ctrl+Y；mac 上它是「没有这个动作」，不接管。
          key: 'Mod-y',
          run: (view) => (isMacLike() ? false : redoFallback(view)),
        },
        {
          key: 'Enter',
          run: (view) => {
            // 整篇 CM 不做这个便利：它靠重写整篇（changes from 0 to length）实现，
            // 大文件是几十 MB 的全量复制；源码档里更是把用户刚排好的原文重洗一遍
            // ——源码档的意义就是「所见即磁盘」，不该被自动改写。两边都交给普通换行。
            if (config.largeDocument || config.wholeDocument) return false
            // ``` 之后回车 → 展开成代码块（光标进块内）。返回 false 时
            // 交给 lang-markdown 的列表续行等默认行为。
            const { state } = view
            const sel = state.selection.main
            if (!sel.empty) return false
            const line = state.doc.lineAt(sel.head)
            const before = state.doc.line(line.number)
            // 已闭合的围栏：数一数前面还有几个 ``` 行
            let fences = 0
            for (let i = 1; i < line.number; i++) {
              if (/^\s*```/.test(state.doc.line(i).text)) fences++
            }
            void before
            const r = expandFence(state.doc.toString(), sel.head, fences)
            if (!r) return false
            view.dispatch({
              changes: { from: 0, to: state.doc.length, insert: r.text },
              selection: { anchor: r.cursor },
              scrollIntoView: true,
              userEvent: 'input',
            })
            return true
          },
        },
      ]),
    ),
  )

  if (config.structuralKeymap) {
    const keys = config.structuralKeymap
    const bindings: { key: string; run: (view: EditorView) => boolean }[] = []
    const bind = (key: string, fn?: (view: EditorView) => boolean) => {
      if (fn) bindings.push({ key, run: (view) => fn(view) })
    }
    bind('Enter', keys.Enter)
    bind('Backspace', keys.Backspace)
    bind('ArrowUp', keys.ArrowUp)
    bind('ArrowDown', keys.ArrowDown)
    bind('ArrowLeft', keys.ArrowLeft)
    bind('ArrowRight', keys.ArrowRight)
    // markdown() 自己的 Enter 也是 Prec.high，而且挂得更早，会先续上引用/列表。
    // 离开引用和列表必须抢在那条前面，否则块末回车永远进不了 splitBlock。
    if (bindings.length) extensions.push(Prec.highest(keymap.of(bindings)))
  }
  /** 把当前选区（含视口坐标）报给外部；空选区或失焦报 null。 */
  const reportSelection = (view: EditorView): void => {
    const hook = config.onSelectionChange
    if (!hook) return
    if (!view.hasFocus) return hook(null)
    const sel = view.state.selection.main
    if (sel.empty) return hook(null)
    const from = view.coordsAtPos(sel.from)
    const to = view.coordsAtPos(sel.to)
    if (!from || !to) return hook(null)
    // 多行选区：取两端的并集，够浮条定位用（不求像素级精确）
    const left = Math.min(from.left, to.left)
    const right = Math.max(from.right, to.right)
    const top = Math.min(from.top, to.top)
    const bottom = Math.max(from.bottom, to.bottom)
    hook({
      text: view.state.sliceDoc(sel.from, sel.to),
      from: sel.from,
      to: sel.to,
      rect: new DOMRect(left, top, Math.max(1, right - left), Math.max(1, bottom - top)),
    })
  }

  const saved = reusableHistory(config.initialState, doc)
  const view = new EditorView({
    parent: host,
    // 复用旧状态时只搬正文 / 选区 / 历史，扩展必须是本次新建的这份——
    // 旧 state 里冻着旧挂载的闭包，直接拿来建视图等于本次配置白传。
    state: saved ? remountState(saved, doc, extensions) : EditorState.create({ doc, extensions }),
  })
  return {
    view,
    destroy: () => {
      disposed = true
      view.destroy()
    },
    applyFind: (hits, current) => {
      if (config.wholeDocument) applyFindHits(view, hits, current)
    },
    clearFind: () => {
      if (config.wholeDocument) clearFindHits(view)
    },
  }
}
