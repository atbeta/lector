import type { BlockView } from '@lector/core'
import type { FindHost } from './documentSurface.ts'
import { createReplacement, type FindOptions } from './findMatch.ts'

/** 点击时重新检查尾部。解析状态可能已经和面板显示的不同。 */
export function replaceAllMatches(host: FindHost, query: string, to: string, opts: FindOptions) {
  if (host.kind !== 'blocks' || !query) return 'unavailable'
  if (host.getBlocks().some(block => block.kind === 'pending')) return 'pending'
  host.replaceAll(query, to, opts)
  return 'done'
}

/** 写入端也必须保证整批可替换。提交、失效历史和通知仍由块承载负责。 */
export function planFindReplacement(blocks: readonly BlockView[], query: string, to: string, opts: FindOptions) {
  const changes = new Map<BlockView, string>()
  if (blocks.some(block => block.kind === 'pending')) return changes
  const replace = createReplacement(query, to, opts)
  for (const block of blocks) {
    const raw = replace(block.raw)
    if (raw !== block.raw) changes.set(block, raw)
  }
  return changes
}
