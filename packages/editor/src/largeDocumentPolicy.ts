/**
 * 绝对内存上限。再"轻"的文档，几十 MB 的正文加每块的 mdast 也会把 webview 压垮，
 * 所以字节数本身留一条硬线兜底。
 */
export const HARD_MAX_BYTES = 20 * 1024 * 1024

/**
 * 单个"切不开的巨块"的行数上限。
 *
 * 分块解析靠空行 / 标题等安全边界把全文切开，块数与耗时才随规模线性增长。
 * 但一串没有空行的列表项 / 表格行（`- x\n- y\n…`）没有任何安全边界，整篇落成
 * **一个块**，退回单块解析又变超线性：实测 1 万行 2.3s、4 万行 15s、且 4 万行
 * 就吃到 1.8GB。所以先用最长连续非空行数把这种文档挡在解析之前。
 */
export const MAX_BLOCK_RUN = 5_000

/**
 * 投影块数上限。这是内存线：再往上 webview 会被 mdast 吃光，才离开块预览。
 *
 * 分块解析之后，耗时和内存随块数线性增长。大约 15 万块是 20 秒 / 1.2GB。
 * 10MB 空行分隔的散文大约 8 万块，3MB 普通段落大约几千到几万块，都低于这条线，
 * 留在块 IR 里阅读，预览不降级。屏外块先不画 HTML，解析让出主线程，
 * 所以打开就能读，不必等全文进 DOM。
 */
export const MAX_IR_BLOCKS = 150_000

/** 一遍扫描，不切行、不复制全文。与 CM 一致，CRLF、裸 CR、LF 各算一个换行。 */
export function scanText(text: string): { lines: number; longestRun: number } {
  let lines = 0
  let run = 0
  let longestRun = 0
  let nonblank = false
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i)
    if (c !== 10 && c !== 13) {
      if (c !== 32 && c !== 9) nonblank = true
      continue
    }
    if (c === 13 && text.charCodeAt(i + 1) === 10) i++
    lines++
    run = nonblank ? run + 1 : 0
    if (run > longestRun) longestRun = run
    nonblank = false
  }
  if (nonblank) longestRun = Math.max(longestRun, run + 1)
  return { lines, longestRun }
}

/** 按首屏密度外推全文块数。headEnd 是首屏覆盖到的字符偏移。 */
export function projectBlockCount(headBlocks: number, headEnd: number, totalLen: number): number {
  if (headEnd <= 0 || headBlocks <= 0) return headBlocks
  return Math.ceil((headBlocks * totalLen) / headEnd)
}

/** 开解析之前的廉价判据：字节硬线，或一个切不开的巨块。 */
export function precheckTooLarge(bytes: number, longestRun: number): boolean {
  return bytes > HARD_MAX_BYTES || longestRun > MAX_BLOCK_RUN
}

/** 首屏采样后的判据：投影全文块数超预算。 */
export function projectedTooLarge(headBlocks: number, headEnd: number, totalLen: number): boolean {
  return projectBlockCount(headBlocks, headEnd, totalLen) > MAX_IR_BLOCKS
}

/** scanText.lines 统计换行符。状态栏与整篇 CM 一样保留末尾空行，空文档计零行。 */
export function inspectDocument(text: string, bytes: number) {
  const { lines, longestRun } = scanText(text)
  return { bytes, totalLines: text.length ? lines + 1 : 0, large: precheckTooLarge(bytes, longestRun) }
}
