interface TitlebarMeasurements {
  bar: { left: number; right: number }
  text: { left: number; right: number }
  leadWidth: number
  actions: { left: number; width: number } | null
  moreWidth: number
}

/** 标题居中于正文列。窄窗优先保留导航和操作区，文件名不足的部分由 CSS 省略。 */
export function titlebarLayout({ bar, text, leadWidth, actions, moreWidth }: TitlebarMeasurements) {
  const left = Math.round(text.left)
  const right = Math.round(text.right)
  const center = (left + right) / 2
  // 更多按钮绝对定位，不占文件名的布局宽度，需要额外预留按钮和间距。
  const more = moreWidth > 0 ? moreWidth + 6 : 0
  const titleMax = actions
    ? Math.max(0, Math.round(2 * (Math.round(actions.left) - 14 - center - more)))
    : null
  // 右内边距与组间空隙共预留 22px，macOS 红绿灯的最小间距由样式表负责。
  const maxInset = Math.max(14, bar.right - bar.left - leadWidth - (actions?.width ?? 0) - 22)
  const clampLeft = left - Math.round(bar.left)
  return {
    clampLeft,
    clampRight: Math.round(bar.right) - right,
    inset: Math.round(Math.min(Math.max(14, clampLeft), maxInset)),
    titleMax,
    actionsWidth: actions ? Math.round(actions.width) + 22 : null,
  }
}
