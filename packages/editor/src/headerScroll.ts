import { createBindingGroup } from './interactionLifecycle.ts'

const startBinding = createBindingGroup()

/** 只有当前正文的滚动位置决定顶栏分隔影，块内 CM 和嵌套滚动容器不参与。 */
export function mountHeaderScrollState(getScroller?: () => HTMLElement | null): () => void {
  const bar = document.getElementById('titlebar')
  const content = document.getElementById('content')
  if (!bar || !content) return () => {}
  const lifetime = startBinding(bar)
  const { signal } = lifetime
  const active = getScroller ?? (() => content)
  let frame: number | undefined

  const update = () => {
    if (signal.aborted) return
    // 切档可能发生在事件和下一帧之间，始终重新取当前滚动层。
    bar.classList.toggle('scrolled', (active()?.scrollTop ?? 0) > 4)
  }

  function schedule(): void {
    if (signal.aborted || frame !== undefined) return
    frame = requestAnimationFrame(() => {
      frame = undefined
      update()
    })
  }

  content.addEventListener('scroll', event => {
    if (event.target === active()) schedule()
  }, { capture: true, passive: true, signal })
  window.addEventListener('lector:doc-changed', update, { signal })
  // 切档后新滚动层可能一直停在顶部，不会主动派发 scroll。
  const modes = new MutationObserver(schedule)
  modes.observe(document.documentElement, { attributes: true, attributeFilter: ['data-mode'] })
  lifetime.own(() => {
    modes.disconnect()
    if (frame !== undefined) cancelAnimationFrame(frame)
    bar.classList.remove('scrolled')
  })
  update()
  return lifetime.dispose
}
