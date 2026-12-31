import type { MdastBlocks, MdastNode as Node } from './mdastTypes.ts'

interface Definition {
  url: string
  title: string | null
}

/** 定义节点只在块级容器里；段落/标题/表格内部是行内内容，不必下探。 */
const NO_DEFINITIONS_INSIDE = new Set(['paragraph', 'heading', 'table', 'code', 'math', 'html', 'yaml'])

function collectDefinitions(
  mdast: unknown,
  into: Map<string, Definition>,
): void {
  const n = mdast as Node | Node[] | null | undefined
  if (!n) return
  if (Array.isArray(n)) {
    for (const c of n) collectDefinitions(c, into)
    return
  }
  if (n.type === 'definition') {
    const id = n.identifier ?? ''
    if (id && !into.has(id)) into.set(id, { url: n.url ?? '', title: n.title ?? null })
    return
  }
  if (n.children && !NO_DEFINITIONS_INSIDE.has(n.type)) collectDefinitions(n.children, into)
}

/** 这块的预览会不会读链接定义表。定义表变了只需要重画这些块。 */
export function mdastHasLinkReference(mdast: unknown): boolean {
  if (!mdast || typeof mdast !== 'object') return false
  if (Array.isArray(mdast)) return mdast.some((node) => mdastHasLinkReference(node))
  const node = mdast as { type?: string; children?: unknown[] }
  if (node.type === 'linkReference' || node.type === 'imageReference') return true
  return !!node.children?.some((child) => mdastHasLinkReference(child))
}

/** 每篇文档独立维护定义。mdast 已归一化 identifier，同名定义按文档顺序首个生效。 */
export function createLinkDefinitions() {
  let definitions = new Map<string, Definition>()

  function addLinkDefinitions(blocks: MdastBlocks): boolean {
    const before = definitions.size
    for (const block of blocks) collectDefinitions(block.mdast, definitions)
    return before !== definitions.size
  }

  // 全量重建与增量追加共用同一份比较基准，追加后清空也必须触发重绘。
  function setLinkDefinitions(blocks: MdastBlocks): boolean {
    const next = new Map<string, Definition>()
    for (const block of blocks) collectDefinitions(block.mdast, next)
    if (next.size === definitions.size) {
      let same = true
      for (const [id, def] of next) {
        const prev = definitions.get(id)
        if (prev?.url !== def.url || prev.title !== def.title) {
          same = false
          break
        }
      }
      if (same) return false
    }
    definitions = next
    return true
  }

  /** 解析后复用普通链接和图片的渲染及过滤规则。 */
  function resolve(n: Node): Node | undefined {
    const def = definitions.get(n.identifier ?? '')
    if (!def) return
    return n.type === 'imageReference'
      ? { type: 'image', url: def.url, alt: n.alt ?? '' }
      : { type: 'link', ...def, children: n.children ?? [] }
  }

  return { setLinkDefinitions, addLinkDefinitions, resolve, clear: () => definitions.clear() }
}
