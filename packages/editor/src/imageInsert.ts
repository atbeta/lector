const IMAGE_EXT = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'avif'])

/** SHA-256 前 6 字节（12 hex 字符），用作去重 key。够用、不算长。 */
export async function imageContentHash(bytes: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  const view = new Uint8Array(digest)
  let s = ''
  for (let i = 0; i < 6; i++) s += view[i]!.toString(16).padStart(2, '0')
  return s
}

const MIME_EXT: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/avif': 'avif',
}

export function isImageMime(mime: string): boolean {
  return Object.prototype.hasOwnProperty.call(MIME_EXT, mime.toLowerCase())
}

export function extFromMime(mime: string): string | null {
  return MIME_EXT[mime.toLowerCase()] ?? null
}

function pad(n: number): string {
  return String(n).padStart(2, '0')
}

/** 本地时区 YYYYMMDD-HHMMSS。 */
export function formatStamp(d: Date): string {
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`
}

export function pastedFileName(d: Date, mime: string): string | null {
  const ext = extFromMime(mime)
  if (!ext) return null
  return `pasted-${formatStamp(d)}.${ext}`
}

export function sidecarRelPath(fileName: string): string {
  return `images/${fileName}`
}

/**
 * 展开图片目录模板为「相对文档目录」的一块路径（单段，无分隔符）。
 * 支持 `{filename}`（文档基名去扩展名）；其余原样保留。
 * 模板非法（空/含路径分隔/穿越段/纯 `{filename}` 展开后为空）→ null，调用方回退 images/。
 */
export function expandImageDir(
  template: string,
  mdStem: string | null,
): string | null {
  const t = template?.trim() ?? ''
  if (t === '' || t.includes('..') || /[\\/]/.test(t)) return null
  const expanded = t
    .replace(/\{filename\}/g, mdStem?.trim() ? mdStem.trim() : 'untitled')
    .replace(/[^ \w.\u4e00-\u9fff-]+/gu, '')
  if (expanded.trim() === '' || expanded.includes('..') || /[\\/]/.test(expanded)) return null
  return expanded
}

/**
 * 上传中占位的伪协议：粘贴/拖入后 imageWriteback 先落 `![](lector-upload://<token>)`，
 * 异步管线（落盘 + 可能上传）跑完再把 token 文本替换成最终 src。
 * 渲染层（mdastHtml）认这个前缀画占位框；它永远不会成为真实的图片地址。
 */
export const IMAGE_PENDING_SCHEME = 'lector-upload://'

export function imageDestination(src: string): string {
  return src.replace(/ /g, '%20')
}

export function imageMarkdown(relPath: string, alt = ''): string {
  // 目录模板可能含空格（`My Notes.assets`），CommonMark 的 []() 目标遇空格会错位，
  // 这里统一把空格百分号编码（协议侧会解码回去），中文/其他字符原样保留。
  return `![${alt}](${imageDestination(relPath)})`
}

export function insertAt(text: string, offset: number, chunk: string): { text: string; caret: number } {
  const o = Math.max(0, Math.min(text.length, offset))
  return { text: text.slice(0, o) + chunk + text.slice(o), caret: o + chunk.length }
}

/** 拖入文件只留 basename；空格/非法字符改成 -；拒绝非图片扩展与逃逸。
 *  与旧版只认 `[A-Za-z0-9._-]` 的差异：保留中文/全角字符——生活里拖进来最多的
 *  就是「截图_2026.png」这种名字，硬把中文全剔掉会得到 `pasted-<时间戳>.png`。 */
export function safeDropName(original: string): string | null {
  const base = original.replace(/\\/g, '/').split('/').pop() ?? ''
  const trimmed = base.trim()
  if (!trimmed || trimmed === '.' || trimmed === '..') return null
  const dot = trimmed.lastIndexOf('.')
  if (dot <= 0) return null
  const ext = trimmed.slice(dot + 1).toLowerCase()
  if (!IMAGE_EXT.has(ext)) return null
  // 保留：拉丁、数字、CJK 等非 ASCII Letter、`-._`；其余（空格、符号）→ `-`。
  const stem = trimmed
    .slice(0, dot)
    .replace(/[^\p{L}\p{N}._-]+/gu, '-')
    .replace(/^-+|-+$/g, '')
  if (!stem) return null
  return `${stem}.${ext}`
}

export function fileToBase64(bytes: ArrayBuffer): string {
  const u8 = new Uint8Array(bytes)
  let bin = ''
  const chunk = 0x8000
  for (let i = 0; i < u8.length; i += chunk) {
    bin += String.fromCharCode(...u8.subarray(i, i + chunk))
  }
  return btoa(bin)
}
