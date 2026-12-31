import type { MermaidTheme } from './mermaidTheme.ts'

interface MermaidApi {
  initialize(config: Record<string, unknown>): void
  render(id: string, code: string, host: HTMLElement): Promise<{ svg: string }>
}

async function loadMermaid(): Promise<MermaidApi> {
  return (await import('mermaid')).default
}

/** 只在串行队列内调用。懒加载成功后才持有库，动态导入失败时下一张图可以重试。 */
export function createMermaidRuntime(load = loadMermaid) {
  let api: MermaidApi | undefined
  let initialized: string | null = null

  return async function prepare({ key, config }: MermaidTheme): Promise<MermaidApi> {
    api ??= await load()
    if (key === null || initialized !== key) {
      // initialize 可能改过全局状态再抛错。导出成功后也要让下一次预览重新初始化。
      initialized = null
      api.initialize(config)
      initialized = key
    }
    return api
  }
}

let sequence = 0

export function nextMermaidId(): string {
  return `lector-mmd-${++sequence}`
}
