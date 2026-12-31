/** 只留已成功绘制的预览。读取或覆盖都移动到末尾，超限时释放最早使用的 SVG。 */
export function createMermaidSvgCache(limit = 200) {
  const entries = new Map<string, string>()
  return {
    get(key: string) {
      const svg = entries.get(key)
      if (svg !== undefined) {
        entries.delete(key)
        entries.set(key, svg)
      }
      return svg
    },
    put(key: string, svg: string) {
      entries.delete(key)
      entries.set(key, svg)
      if (entries.size > limit) {
        const oldest = entries.keys().next().value
        if (oldest !== undefined) entries.delete(oldest)
      }
    },
    clear: () => entries.clear(),
  }
}
