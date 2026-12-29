import { restoreLineEndings } from '@lector/core'
import { Text, type ChangeDesc } from '@codemirror/state'

/**
 * CM 装载文档时的切行口径（@codemirror/state 的 DefaultSplit）。
 *
 * CM 里的文档只有 LF 形态：磁盘原文的 CRLF / 裸 CR 在装载时就被规整掉了。
 * 所以比「用户改过没有」要按内容比，不能直接比字符串——
 * 否则一个没动过的 CRLF 文件会被判成已改（反方向的误判同样要命）。
 */
export function toCmText(text: string): Text {
  return Text.of(text.split(/\r\n?|\n/))
}

/**
 * 整篇 CM 的混合行尾映射。只在原文有 CR 时跟踪变更区间，不持有历史正文，
 * 不逐键扫描全文。保存时原样拼接未变区间，多处插删行之间的行尾也不漂移。
 */
export class WholeDocumentText {
  private mixed: string | null = null
  private changes: ChangeDesc | null = null

  reset(raw: string): void {
    this.mixed = raw.includes('\r') ? raw : null
    this.changes = null
  }

  update(changes: ChangeDesc): void {
    if (this.mixed !== null) this.changes = this.changes?.composeDesc(changes) ?? changes
  }

  serialize(doc: Text): string {
    const raw = this.mixed
    if (raw === null) return doc.toString()
    if (!this.changes) return raw
    // CM 的偏移把 CRLF 算成一个字符。变更区间有序，只需向前扫一遍原文。
    let offset = 0
    let cmOffset = 0
    const advance = (to: number) => {
      while (cmOffset < to) {
        if (raw[offset] === '\r' && raw[offset + 1] === '\n') offset++
        offset++
        cmOffset++
      }
      return offset
    }
    const parts: string[] = []
    const append = (part: string) => {
      if (!part) return
      // 插入空行或删掉行内容后，片段接缝处的裸 CR 和 LF 仍是两个换行。
      if (part.startsWith('\n') && parts[parts.length - 1]?.endsWith('\r')) parts.push('\r')
      parts.push(part)
    }
    this.changes.iterChangedRanges((fromA, toA, fromB, toB) => {
      const start = offset
      const from = advance(fromA)
      append(raw.slice(start, from))
      const removed = raw.slice(from, advance(toA))
      const inserted = doc.sliceString(fromB, toB)
      append(removed.includes('\r') ? restoreLineEndings(inserted, removed) : inserted)
    })
    append(raw.slice(offset))
    return parts.join('')
  }
}
