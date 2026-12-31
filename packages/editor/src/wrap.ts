// 行内格式的包裹/解包：⌘B / ⌘I / ⌘E / ⌘K 的纯逻辑。
//
// 抽成纯函数是为了能测：这类「选中 → 变换 → 光标落点」的逻辑最容易在边界上出错
// （空选区、已包裹、选中内容自带空格、光标在词中间），而它在 UI 上出错只是「有点怪」，
// 不报错、不留痕。纯函数 + 表单测试能把这些边界一次钉死。

export interface WrapResult {
  /** 替换后的整段文本（调用方按 changes 应用也可以，这里给出结果便于测试） */
  text: string
  /** 变换后应当选中的区间（相对新文本） */
  selection: { from: number; to: number }
}

export interface WrapOptions {
  /** 左定界符，如 `**` */
  left: string
  /** 右定界符，默认与左相同 */
  right?: string | undefined
  /**
   * 链接这类「两段式」语法的第二段占位文本。
   * 给了它就按 `[选中](占位)` 处理，并且光标落在占位上（提示用户继续输入）。
   */
  placeholder?: string | undefined
  /** 插入空链接时的本地化标签。 */
  emptyLabel?: string
}

/** 判断位置是否落在单词字符上（字母/数字/CJK/下划线）。 */
function isWordChar(ch: string | undefined): boolean {
  if (!ch) return false
  return /[\p{L}\p{N}_]/u.test(ch)
}

/** 从 pos 向两侧扩到词边界。 */
function wordAt(text: string, pos: number): { from: number; to: number } | null {
  if (!isWordChar(text[pos])) return null
  let from = pos
  let to = pos
  while (from > 0 && isWordChar(text[from - 1])) from--
  while (to < text.length && isWordChar(text[to])) to++
  return from === to ? null : { from, to }
}

interface WrapSource {
  length: number
  sliceString(from: number, to: number): string
  lineAt(pos: number): { text: string; from: number }
}

interface WrapEdit {
  changes: { from: number; to: number; insert: string }[]
  selection: WrapResult['selection']
}

/** 只改两端的标记，未改动的段落、行尾和查找坐标仍由原来的正文承载。 */
export function wrapEdits(doc: WrapSource, from: number, to: number, opts: WrapOptions): WrapEdit {
  const { left, right = left, placeholder } = opts
  const range = (start: number, length: number) => ({ from: start, to: start + length })
  const insert = (at: number, text: string) => ({ from: at, to: at, insert: text })
  if (placeholder !== undefined) {
    // 只有可能已经选中完整链接时才读取选区。已有链接只跳到地址，不制造正文变更。
    if (to > from && doc.sliceString(from, from + 1) === '[' && doc.sliceString(to - 1, to) === ')') {
      const match = doc.sliceString(from, to).match(/^\[([^\]]*)\]\(([^)]*)\)$/)
      if (match) return { changes: [], selection: range(from + match[1]!.length + 3, match[2]!.length) }
    }
    const label = from === to ? opts.emptyLabel ?? '链接文字' : ''
    return {
      changes: [insert(from, '[' + label), insert(to, '](' + placeholder + ')')],
      selection: range(to + label.length + 3, placeholder.length),
    }
  }

  if (from === to) {
    const line = doc.lineAt(from)
    const word = wordAt(line.text, from - line.from)
    if (!word) return { changes: [insert(from, left + right)], selection: range(from + left.length, 0) }
    from = line.from + word.from
    to = line.from + word.to
  }

  // 先看选区外侧，再看是否连同标记一起选中了。
  const wrapped = (start: number, end: number) =>
    start >= 0 && end <= doc.length && end - start > left.length + right.length &&
    doc.sliceString(start, start + left.length) === left && doc.sliceString(end - right.length, end) === right
  if (wrapped(from - left.length, to + right.length)) {
    from -= left.length
    to += right.length
  } else if (!wrapped(from, to)) {
    return {
      changes: [insert(from, left), insert(to, right)],
      selection: range(from + left.length, to - from),
    }
  }
  return {
    changes: [
      { from, to: from + left.length, insert: '' },
      { from: to - right.length, to, insert: '' },
    ],
    selection: range(from, to - from - left.length - right.length),
  }
}

export function toggleWrap(text: string, from: number, to: number, opts: WrapOptions): WrapResult {
  const { changes, selection } = wrapEdits({
    length: text.length,
    sliceString: (a, b) => text.slice(a, b),
    lineAt: () => ({ text, from: 0 }),
  }, from, Math.min(to, text.length), opts)
  for (const edit of changes.reverse()) text = text.slice(0, edit.from) + edit.insert + text.slice(edit.to)
  return { text, selection }
}

/**
 * 代码围栏展开：在 ``` 之后回车生成一个空代码块，光标进到块内。
 * 返回 null 表示不该处理（当前行不是孤立围栏）。
 */
export function expandFence(
  text: string,
  pos: number,
  fenceCountBefore: number,
): { text: string; cursor: number } | null {
  const lineStart = text.lastIndexOf('\n', pos - 1) + 1
  const lineEnd = text.indexOf('\n', pos)
  const line = text.slice(lineStart, lineEnd === -1 ? text.length : lineEnd)
  if (pos !== lineStart + line.length) return null
  if (!/^\s*```\s*$/.test(line)) return null
  // 前面的围栏数是奇数 = 当前这行是闭合符，不展开
  if (fenceCountBefore % 2 !== 0) return null
  const indent = line.match(/^\s*/)?.[0] ?? ''
  const insert = `\n${indent}\n${indent}\`\`\``
  return { text: text.slice(0, pos) + insert + text.slice(pos), cursor: pos + 1 + indent.length }
}

/**
 * 选中文字时粘贴一个 http(s) URL，自动包成 `[文字](url)` 而不是把选中文字覆盖掉。
 * 任一前提不成立（选区多行/本身就是链接/含方括号、粘贴内容不是合法单行 URL）都返回 null，
 * 交回常规粘贴流程，绝不误改用户原文。
 */
export function linkifyPastedUrl(selected: string, pasted: string): string | null {
  if (!selected || !selected.trim() || /[\r\n[\]]/.test(selected)) return null
  if (/^https?:\/\//i.test(selected.trim())) return null
  const url = pasted.trim()
  if (!url || /\s/.test(url)) return null
  try {
    const parsed = new URL(url)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
  } catch {
    return null
  }
  const dest = /[()]/.test(url) ? `<${url}>` : url
  return `[${selected}](${dest})`
}
