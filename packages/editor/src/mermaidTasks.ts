// 每个块渲染器独立等待自己仍在显示的图。Mermaid 库的串行队列仍由 mermaid.ts 管理。
export function createMermaidTasks() {
  const active = new Map<object, symbol>()
  const waiting = new Set<() => void>()

  function cancel(target: object): boolean {
    if (!active.delete(target)) return false
    if (!active.size) {
      for (const resolve of waiting) resolve()
      waiting.clear()
    }
    return true
  }

  async function render(
    target: object,
    draw: () => Promise<string>,
    show: (svg: string) => void,
    fail: (message: string) => void,
  ) {
    const ticket = Symbol()
    active.set(target, ticket)
    const current = () => active.get(target) === ticket
    try {
      const svg = await draw()
      if (current()) show(svg)
    } catch (err) {
      if (current()) fail(err instanceof Error ? err.message : String(err))
    } finally {
      if (current()) cancel(target)
    }
  }

  function whenIdle(): Promise<void> {
    if (!active.size) return Promise.resolve()
    return new Promise(resolve => waiting.add(resolve))
  }

  return { render, cancel, whenIdle }
}

export type MermaidTasks = ReturnType<typeof createMermaidTasks>
