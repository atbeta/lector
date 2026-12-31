export function esc(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

/** 预览链接只允许安全协议；危险协议降级为纯文本。 */
export function safeHref(url: string): string | null {
  const t = url.trim()
  if (!t || /[\x00-\x1f\x7f]/.test(t)) return null
  if (t.startsWith('#')) return t
  if (/^(https?:|mailto:)/i.test(t)) return t
  // 无 scheme 的相对路径：可以展示，点击时由编辑器拦截导航
  if (!/^[a-z][a-z0-9+.-]*:/i.test(t)) return t
  return null
}
