import {
  isWhitespaceGap,
  kindFromMdast,
  parseBlockRoots,
  parseBlocks,
  type BlockKind,
  type DefinitionSet,
} from '@lector/core'

/**
 * 一块原文变化后，预览该用的树。
 *
 * 普通块走 parseBlockRoots（一段被改成多段时根可以有多个）。
 * details 跨度在打开时被收成一整段 html 源码；这里认出同一种合并结果，
 * 继续把整段原文放进 html 节点，不把内部列表拆出来。
 */
export function mdastForEditedBlock(
  text: string,
  defs?: DefinitionSet,
): { mdast: unknown; kind: BlockKind } {
  if (/<details[\s>]/i.test(text)) {
    const kept = parseBlocks(text).filter(block => !isWhitespaceGap(block))
    const only = kept.length === 1 ? kept[0] : undefined
    const node = only?.mdast as { type?: string; value?: string } | null | undefined
    if (only?.kind === 'html' && node?.type === 'html' && node.value === only.raw) {
      return { mdast: { type: 'html', value: text }, kind: 'html' }
    }
  }
  const roots = parseBlockRoots(text, defs)
  return {
    mdast: roots.length <= 1 ? (roots[0] ?? null) : roots,
    kind: kindFromMdast(roots[0]),
  }
}
