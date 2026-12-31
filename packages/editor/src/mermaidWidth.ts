/** 以真正提交渲染的栏宽为基准。拖动回原宽、摘下节点或重挂后，旧的防抖任务都应失效。 */
export function observeMermaidWidth(diagram: HTMLElement, draw: (width: number | undefined) => void) {
  let observer: ResizeObserver | undefined
  let timer: number | undefined
  let drawnWidth: number | undefined

  function measure() {
    return Math.round(diagram.clientWidth)
  }

  function paint(width: number) {
    drawnWidth = width
    draw(width || undefined)
  }

  function changed(width: number) {
    return width > 0 && (!drawnWidth || Math.abs(width - drawnWidth) >= 16)
  }

  function start() {
    if (observer) return
    const ro = new ResizeObserver(() => {
      if (observer !== ro) return
      window.clearTimeout(timer)
      if (!diagram.isConnected || !changed(measure())) return
      timer = window.setTimeout(() => {
        if (observer !== ro || !diagram.isConnected) return
        const width = measure()
        if (changed(width)) paint(width)
      }, 250)
    })
    observer = ro
    ro.observe(diagram)
    const width = measure()
    if (drawnWidth === undefined || changed(width)) paint(width)
  }

  function stop(unfinished: boolean) {
    observer?.disconnect()
    observer = undefined
    window.clearTimeout(timer)
    if (unfinished) drawnWidth = undefined
  }

  return { start, stop, width: () => measure() || undefined }
}
