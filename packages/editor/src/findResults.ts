import type { FindHost } from './documentSurface.ts'
import { compileFind, scanLineSource, type FindOptions, type FindMatch, type CompiledFind } from './findMatch.ts'

export interface FindResults {
  pattern: CompiledFind
  total: number
  pending: boolean
  blocks: Map<string, number>
  hits: FindMatch[]
}

/** 同一次查询只编译一次。块档保留按文档顺序的计数，整篇 CM 保留文档偏移。 */
export function collectFindResults(host: FindHost, query: string, opts: FindOptions): FindResults {
  const pattern = compileFind(query, opts)
  const results: FindResults = { pattern, total: 0, pending: false, blocks: new Map(), hits: [] }
  if (host.kind === 'source') {
    if (pattern.ok) {
      results.hits = scanLineSource(host.getDoc(), pattern)
      results.total = results.hits.length
    }
    return results
  }
  for (const block of host.getBlocks()) {
    if (block.kind === 'pending') {
      results.pending = true
    } else if (pattern.ok) {
      const count = pattern.find(block.raw).length
      if (count) results.blocks.set(block.id, count)
      results.total += count
    }
  }
  return results
}
