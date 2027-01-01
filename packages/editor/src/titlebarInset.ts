import { createBindingGroup } from './interactionLifecycle.ts'
import { titlebarLayout } from './titlebarLayout.ts'

const startBinding = createBindingGroup()

function textEdges(content: HTMLElement) {
  // 真实块的右沿已扣除 Windows 经典滚动条。整篇 CM 和空态才回退到容器内边距。
  const block = content.querySelector<HTMLElement>('.block:not(.gap)')
  if (block) return block.getBoundingClientRect()
  const style = getComputedStyle(content)
  const rect = content.getBoundingClientRect()
  return {
    left: rect.left + (Number.parseFloat(style.paddingLeft) || 0),
    right: rect.right - (Number.parseFloat(style.paddingRight) || 0),
  }
}

function setPixels(style: CSSStyleDeclaration, name: string, value: number | null): void {
  if (value === null) style.removeProperty(name)
  else style.setProperty(name, `${value}px`)
}

function sync(bar: HTMLElement, content: HTMLElement): void {
  // 同一轮先读完几何，再集中写回，避免写一次 CSS 变量就强制布局一次。
  const layout = titlebarLayout({
    bar: bar.getBoundingClientRect(),
    text: textEdges(content),
    leadWidth: bar.querySelector('.titlebar-lead')?.getBoundingClientRect().width ?? 0,
    actions: bar.querySelector('.titlebar-actions')?.getBoundingClientRect() ?? null,
    moreWidth: bar.querySelector('.titlebar-more')?.getBoundingClientRect().width ?? 0,
  })
  setPixels(bar.style, '--titlebar-clamp-left', layout.clampLeft)
  setPixels(bar.style, '--titlebar-clamp-right', layout.clampRight)
  setPixels(bar.style, '--titlebar-title-max', layout.titleMax)
  // Windows 标题靠左，不受居中标题的最小宽度约束。
  const centered = document.documentElement.dataset.shell !== 'windows'
  bar.classList.toggle('title-too-narrow', centered && layout.titleMax !== null && layout.titleMax < 96)
  setPixels(bar.style, '--titlebar-actions-w', layout.actionsWidth)
  setPixels(document.documentElement.style, '--band-inset', layout.inset)
}

export function syncTitlebarInset(): void {
  const bar = document.getElementById('titlebar')
  const content = document.getElementById('content')
  if (bar && content) sync(bar, content)
}

export function mountTitlebarInset(): () => void {
  const bar = document.getElementById('titlebar')
  const content = document.getElementById('content')
  if (!bar || !content) return () => {}
  const lifetime = startBinding(bar)
  const { signal } = lifetime
  const root = document.documentElement
  let frame: number | undefined
  const schedule = () => {
    if (signal.aborted || frame !== undefined) return
    frame = requestAnimationFrame(() => {
      frame = undefined
      if (!signal.aborted) sync(bar, content)
    })
  }

  // 侧栏改变轨道时正文列可能一直保持最大宽度。另观察侧栏和按钮组，覆盖拖拽与语言变化。
  const sizes = new ResizeObserver(schedule)
  sizes.observe(content)
  sizes.observe(bar)
  const sidebar = document.getElementById('sidebar')
  if (sidebar) sizes.observe(sidebar)
  for (const el of bar.querySelectorAll('.titlebar-lead, .titlebar-actions, .titlebar-more')) sizes.observe(el)

  // 滚动提示的 class 不改变轨道，不能触发整轮测量。
  const signature = () => [root.dataset.mode, root.dataset.shell, ...Array.from(root.classList)
    .filter(name => name !== 'is-scrolling')].join(' ')
  let previous = signature()
  const changes = new MutationObserver(() => {
    const next = signature()
    if (next === previous) return
    previous = next
    schedule()
  })
  changes.observe(root, { attributes: true, attributeFilter: ['class', 'data-mode', 'data-shell'] })
  window.addEventListener('lector:doc-changed', schedule, { signal })
  document.body.addEventListener('transitionend', event => {
    if (event.target === document.body && event.propertyName === 'grid-template-columns') schedule()
  }, { signal })
  lifetime.own(() => {
    sizes.disconnect()
    changes.disconnect()
    if (frame !== undefined) cancelAnimationFrame(frame)
    for (const key of ['--titlebar-clamp-left', '--titlebar-clamp-right', '--titlebar-title-max', '--titlebar-actions-w']) {
      bar.style.removeProperty(key)
    }
    bar.classList.remove('title-too-narrow')
    root.style.removeProperty('--band-inset')
  })
  sync(bar, content)
  return lifetime.dispose
}
