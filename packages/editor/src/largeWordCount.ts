import { countWordsApprox } from '@lector/core'

const WORD_SCAN_CHUNK = 1 << 20
type Schedule = (run: () => void) => void

/** 在分片末尾附近找空白，避免把跨片的普通单词算两遍。超长无分隔文本仍按预算切开。 */
function chunkEnd(text: string, offset: number): number {
  const end = offset + WORD_SCAN_CHUNK
  if (end >= text.length) return text.length
  for (let i = end - 1; i >= end - 4096; i--) {
    const c = text.charCodeAt(i)
    if (c === 10 || c === 32 || c === 9) return i + 1
  }
  return end
}

/** 大文件和分片解析中的长文共用打开时的近似词数，避免为统计再解析整篇 Markdown。 */
export function countLargeWords(text: string, onDone: (words: number) => void, schedule?: Schedule): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined
  let stopped = false
  let offset = 0
  let words = 0

  function enqueue() {
    if (schedule) schedule(step)
    else timer = setTimeout(step, 0)
  }

  function step() {
    if (stopped) return
    timer = undefined
    const end = chunkEnd(text, offset)
    words += countWordsApprox(text.slice(offset, end))
    offset = end
    if (offset < text.length) return enqueue()
    stopped = true
    onDone(words)
  }

  enqueue()
  return () => {
    stopped = true
    if (timer !== undefined) clearTimeout(timer)
    timer = undefined
  }
}

/** 当前会话最多一个扫描任务。完成时先释放任务引用，再通知可能重开文档的状态栏。 */
export function createLargeWordCount(onReady?: () => void, schedule?: Schedule) {
  let words: number | null = null
  let cancel: (() => void) | undefined

  function reset() {
    cancel?.()
    cancel = undefined
    words = null
  }

  function start(text: string) {
    reset()
    let completed = false
    const stop = countLargeWords(text, result => {
      completed = true
      cancel = undefined
      words = result
      onReady?.()
    }, schedule)
    if (!completed) cancel = stop
  }

  return { start, reset, read: () => words }
}
