import { h } from './domElement.ts'

/** 分段选择器。程序同步只移动指示器，用户选择才通知调用方。 */
export function Segmented<T extends string>(
  value: T,
  options: Array<{ v: T; label: string }>,
  onChange: (v: T) => void,
  signal?: AbortSignal,
) {
  const root = h('div', 'segmented')
  root.setAttribute('role', 'group')
  const indicator = h('span', 'seg-indicator')
  root.appendChild(indicator)
  const buttons = new Map<T, HTMLButtonElement>()
  let active: HTMLButtonElement | undefined

  function placeIndicator() {
    if (signal?.aborted || !active) return
    const { offsetLeft, offsetWidth } = active
    indicator.style.left = `${offsetLeft}px`
    indicator.style.width = `${offsetWidth}px`
  }

  function set(next: T) {
    if (signal?.aborted) return
    const button = buttons.get(next)
    if (!button || button === active) return
    active?.classList.remove('active')
    active?.setAttribute('aria-pressed', 'false')
    active = button
    active.classList.add('active')
    active.setAttribute('aria-pressed', 'true')
    placeIndicator()
  }

  for (const { v, label } of options) {
    const button = h('button', 'seg-item')
    button.type = 'button'
    button.textContent = label
    button.dataset.v = v
    button.setAttribute('aria-pressed', 'false')
    button.addEventListener('click', () => {
      set(v)
      onChange(v)
    }, signal ? { signal } : {})
    buttons.set(v, button)
    root.appendChild(button)
  }
  set(value)
  if (!signal?.aborted) {
    // 面板从隐藏切回可见或字体加载完成后，按钮宽度可能改变。
    const observer = new ResizeObserver(placeIndicator)
    observer.observe(root)
    for (const button of buttons.values()) observer.observe(button)
    signal?.addEventListener('abort', () => observer.disconnect(), { once: true })
  }
  return { root, set }
}
