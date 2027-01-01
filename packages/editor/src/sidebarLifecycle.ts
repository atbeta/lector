import { createBindingGroup, createInteractionLifetime } from './interactionLifecycle.ts'

const startBinding = createBindingGroup()
const HIDE_DELAY_MS = 240

/** 同一窗口只有一条侧栏。重挂先撤掉旧绑定，已取消的请求不能接管现有侧栏。 */
export function mountSidebar(root: HTMLElement, el: HTMLElement, parent?: AbortSignal) {
  const lifetime = parent?.aborted ? createInteractionLifetime() : startBinding(root)
  const { signal, dispose } = lifetime
  if (parent?.aborted) dispose()
  else parent?.addEventListener('abort', dispose, { once: true, signal })

  let hideTimer: number | undefined
  if (!signal.aborted) {
    const previous = root.style.getPropertyValue('--sidebar-w')
    const priority = root.style.getPropertyPriority('--sidebar-w')
    root.classList.add('sidebar-boot')
    const content = document.getElementById('content')
    content?.parentElement?.insertBefore(el, content)

    // 等首帧停靠布局绘制后再允许开合动画。
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => root.classList.remove('sidebar-boot'))
    })
    lifetime.own(() => {
      cancelAnimationFrame(frame)
      window.clearTimeout(hideTimer)
      root.classList.remove('sidebar-boot', 'sidebar-docked', 'sidebar-resizing')
      root.style.setProperty('--sidebar-w', previous, priority)
      el.remove()
    })
  }

  function syncVisibility(open: boolean): void {
    if (open) {
      window.clearTimeout(hideTimer)
      hideTimer = undefined
      el.hidden = false
    } else if (!el.hidden && hideTimer === undefined) {
      // 等网格轨道收完再隐藏。窗口 resize 触发的同步不能反复推迟隐藏。
      hideTimer = window.setTimeout(() => {
        hideTimer = undefined
        el.hidden = true
      }, HIDE_DELAY_MS)
    }
  }

  return { signal, dispose, syncVisibility }
}
