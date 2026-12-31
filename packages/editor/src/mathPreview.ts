import { esc } from './htmlSafety.ts'
import { renderMathToHtml } from './katex.ts'
import type { MathResult, MdastBlocks, MdastNode as Node } from './mdastTypes.ts'

/**
 * 判断一段行内 $…$ 内容是不是「真的数学公式」。
 *
 * micromark-extension-math 没有 Pandoc 的防误判，会把「$5 - $10 之间」这种
 * 价格/区间也解析成 inlineMath（实测 value=`5 - `、`5-`、`100 到 `）。
 * 它们不是公式，硬塞给 KaTeX 只会渲染成一行错位的数学（还悄无声息地把 `$` 吃掉）。
 * 守卫用「是否会含数学记号/变量名」做粗筛：含反斜杠宏、上/下标、花括号、
 * 或拉丁字母（变量名）才当公式；纯数字/标点/中文本的当普通文本，不渲染成公式。
 */
export function looksLikeMath(tex: string): boolean {
  const t = tex.trim()
  if (t === '') return false
  return /[_^{}\\]/.test(t) || /[a-zA-Z]/.test(t)
}

function mathKey(display: boolean, tex: string): string {
  return `${display ? 'block' : 'inline'}::${tex}`
}

function visitMath(
  mdast: unknown,
  cb: (tex: string, display: boolean) => void,
): void {
  const n = mdast as Node | Node[] | null | undefined
  if (!n) return
  if (Array.isArray(n)) {
    for (const c of n) visitMath(c, cb)
    return
  }
  if (n.type === 'math' && typeof n.value === 'string') cb(n.value, true)
  else if (n.type === 'inlineMath' && typeof n.value === 'string') cb(n.value, false)
  else if (n.children) visitMath(n.children, cb)
}

/** 同篇文档的整篇预热、分片和屏外补画共享任务。同步绘制只读取完成的结果。 */
export function createMathPreview(render = renderMathToHtml) {
  const entries = new Map<string, MathResult | Promise<void>>()

  function preRenderMath(blocks: MdastBlocks): Promise<void> | undefined {
    const tasks = new Set<Promise<void>>()
    function schedule(tex: string, display: boolean) {
      if (!display && !looksLikeMath(tex)) return
      const key = mathKey(display, tex)
      const entry = entries.get(key)
      if (entry) {
        if ('html' in entry) return
        tasks.add(entry)
        return
      }
      const task = render(tex, display)
        .then(html => ({ html, failed: false }))
        .catch(() => {
          // 失败也缓存转义后的原文，避免补画时不断重试。
          const cls = display ? 'math-error' : 'math-error-inline'
          return { html: `<span class="${cls}">${esc(tex)}</span>`, failed: true }
        })
        .then(result => {
          // 换文档后，即使同一公式已重新排队，旧结果也不能写回。
          if (entries.get(key) === task) entries.set(key, result)
        })
      entries.set(key, task)
      tasks.add(task)
    }
    for (const block of blocks) visitMath(block.mdast, schedule)
    // 没有任务时不能返回已完成的 Promise，调用方会据此决定是否再次补画。
    if (tasks.size) return Promise.all(tasks).then(() => {})
  }

  function read(tex: string, display: boolean): MathResult | undefined {
    const entry = entries.get(mathKey(display, tex))
    return entry && 'html' in entry ? entry : undefined
  }

  return { preRenderMath, read, clear: () => entries.clear() }
}
