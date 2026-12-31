/** Mermaid 的配置是全局的。初始化和异步绘制必须一起排队，失败只交给本次调用方。 */
export function createMermaidQueue() {
  let tail = Promise.resolve()
  const pending = new Map<string, Promise<string>>()

  return function enqueue(key: string | null, draw: () => Promise<string>): Promise<string> {
    // 相同预览在首张 SVG 完成前共享任务。导出没有缓存键，每次都要单独绘制。
    if (key !== null) {
      const existing = pending.get(key)
      if (existing) return existing
    }

    const result = tail.then(draw)
    if (key !== null) pending.set(key, result)
    const finish = () => {
      if (key !== null) pending.delete(key)
    }
    tail = result.then(finish, finish)
    return result
  }
}
