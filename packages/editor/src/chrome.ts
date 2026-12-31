// 窗口外框：平台判定 + Windows 自绘窗口控件。
//
// 现代无标题栏：正文从第一行就是内容，没有原生标题栏那条灰带。
//
//  - Windows / Linux：tauri.conf.json 里 decorations:false，整条顶栏可拖拽，
//    右侧三个自绘按钮（最小化 / 最大化还原 / 关闭）。这三个是系统级动作，
//    经 @lector/shell-web 的 bindWindowControls 走壳的真实窗口命令。
//  - macOS：titleBarStyle: Overlay，原生红绿灯浮在内容上，只让位不自绘。
//    红绿灯是 mac 用户的肌肉记忆，自绘会立刻显得「不是 mac 应用」。
//  - 浏览器预览：按 UA 预演对应平台版式（按钮在位但 disabled），
//    方便在没有壳的环境里调样式。

import { bindWindowControls, detectEnv, onMaximizeHover } from '@lector/shell-web'
import { windowGlyph } from './icons.ts'
import { t } from './i18n.ts'

export type ShellPlatform = 'macos' | 'windows' | 'web'

/** 判定平台：壳里同样用 UA，红绿灯只有 mac 有，其余按 Windows 版式处理。 */
export function detectShellPlatform(): ShellPlatform {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : ''
  // 顺序要紧：Windows 的 UA 里带着「Windows NT」但没有 Mac；
  // 反过来 Chrome 在 mac 上跑 Windows 版式预览时，若先判 Mac 就会永远走不到 Windows。
  if (/Windows|Win32|Win64/i.test(ua)) return 'windows'
  if (/Mac|iPhone|iPad/i.test(ua)) return 'macos'
  return detectEnv() === 'shell' ? 'windows' : 'web'
}

interface WinButton {
  el: HTMLButtonElement
  setGlyph: (name: string, label: string) => void
}

function makeWinButton(label: string, glyph: string, onClick: () => void): WinButton {
  const el = document.createElement('button')
  el.type = 'button'
  el.className = 'win-btn'
  const setGlyph = (name: string, text: string) => {
    el.innerHTML = windowGlyph(name)
    el.title = text
    el.setAttribute('aria-label', text)
  }
  setGlyph(glyph, label)
  el.addEventListener('click', (e) => {
    e.stopPropagation()
    onClick()
  })
  return { el, setGlyph }
}

/**
 * 挂载窗口外框：设 html[data-shell]，Windows 下画出三个窗口控件。
 * 浏览器预览时按 UA 决定版式，所以「Windows 长什么样」在没有壳的机器上也能看。
 */
export function mountWindowControls() {
  const platform = detectShellPlatform()
  document.documentElement.setAttribute('data-shell', platform)
  const host = document.querySelector<HTMLElement>('.window-controls')
  if (!host || platform === 'macos') return { dispose() {}, relabel() {} }

  // 这些字段会被 bindWindowControls 就地替换成真实的壳调用，
  // 所以按钮必须读同一个对象（不能把 actions 拷一份出去）。
  let isMaximized = false
  const handlers = {
    onMinimize: () => {},
    onToggleMaximize: () => {},
    onClose: () => {},
    onMaximizedChange(maximized: boolean) {
      isMaximized = maximized
      maxBtn.setGlyph(maximized ? 'restore' : 'maximize', maximized ? t('winRestore') : t('winMaximize'))
    },
  }

  const minBtn = makeWinButton(t('winMinimize'), 'minimize', () => handlers.onMinimize())
  const maxBtn = makeWinButton(t('winMaximize'), 'maximize', () => handlers.onToggleMaximize())
  const closeBtn = makeWinButton(t('winClose'), 'close', () => handlers.onClose())
  host.replaceChildren(minBtn.el, maxBtn.el, closeBtn.el)
  const preview = detectEnv() !== 'shell'
  const relabel = () => {
    minBtn.setGlyph('minimize', t('winMinimize'))
    handlers.onMaximizedChange(isMaximized)
    closeBtn.setGlyph('close', t('winClose'))
    if (preview) {
      for (const b of [minBtn.el, maxBtn.el, closeBtn.el]) b.title = t('winPreviewUnavailable', { label: b.title })
    }
  }

  // 浏览器预览：按钮在位但不可用，只用于看版式
  if (preview) {
    for (const b of [minBtn.el, maxBtn.el, closeBtn.el]) {
      b.disabled = true
      b.tabIndex = -1
      b.title = t('winPreviewUnavailable', { label: b.title })
    }
    return { dispose: () => host.replaceChildren(), relabel }
  }

  const unbind = bindWindowControls(handlers)

  // Snap 覆盖层（Win11）接管了最大化按钮的鼠标，原生侧把悬停进出转成事件回来，
  // 这里补上 :hover 样式——否则最大化键悬停时没有任何反馈。
  let disposed = false
  let offMaxHover: (() => void) | null = null
  void onMaximizeHover((hovering) => maxBtn.el.classList.toggle('snap-hover', hovering)).then(
    (off) => {
      if (disposed) off()
      else offMaxHover = off
    },
  )

  // 双击顶栏切换最大化：Windows 肌肉记忆，无边框窗口必须自己补。
  // 顶栏自身已是拖拽区（-webkit-app-region / data-tauri-drag-region），
  // 这里只补双击语义。
  const bar = document.getElementById('titlebar')
  const onDblClick = (e: MouseEvent) => {
    if ((e.target as HTMLElement | null)?.closest('button, input, a')) return
    handlers.onToggleMaximize()
  }
  bar?.addEventListener('dblclick', onDblClick)

  const dispose = () => {
    disposed = true
    unbind()
    offMaxHover?.()
    bar?.removeEventListener('dblclick', onDblClick)
    host.replaceChildren()
  }
  return { dispose, relabel }
}

/**
 * 顶栏的两处几何，统一在这里量，写进 CSS 变量。
 *
 * 1. 标题夹取区间的左端 = 正文列的左沿 + 导航区宽。
 *    标题必须在**正文列**上居中，不是在整个窗口上居中——有侧栏时两者差侧栏宽的
 *    一半（实测偏 120px）。夹取区间要和正文列完全重合，才能做到真正对齐。
 *
 * 2. 顶栏左内边距（导航的位置）**故意不等于**正文列左沿。
 *    试过让它对齐正文列：窗口宽到一定程度正文列会在 560px 开外，两个图标跟着
 *    推进去就孤零零悬在顶栏中段，比「左边留白大」更难看。
 *    所以导航回到窗口左边缘的克制留白（mac 上红绿灯之后），
 *    靠一条发丝分区线说明「这里是壳、右边是内容」。
 */
export function syncTitlebarInset(): void {
  const bar = document.getElementById('titlebar')
  const content = document.getElementById('content')
  if (!bar || !content) return

  // 正文列的字面左右沿：优先量真实块元素，拿不到再退回「容器 + 内边距」。
  // 必须用块元素：Windows 上经典滚动条会占掉容器右侧约 10px，
  // 按内边距推算会把右沿多算出去，标题与状态行就会偏右半个滚动条宽。
  const block = content.querySelector<HTMLElement>('.block:not(.gap)')
  const cs = getComputedStyle(content)
  const cb = content.getBoundingClientRect()
  const padL = Number.parseFloat(cs.paddingLeft) || 0
  const padR = Number.parseFloat(cs.paddingRight) || 0
  const textLeft = block ? Math.round(block.getBoundingClientRect().x) : Math.round(cb.x + padL)
  const textRight = block
    ? Math.round(block.getBoundingClientRect().right)
    : Math.round(cb.right - padR)
  const barRight = Math.round(bar.getBoundingClientRect().right)

  // 标题夹取区间 = 正文文字的左右沿，标题因此精确居中于正文列。
  bar.style.setProperty('--titlebar-clamp-left', `${textLeft}px`)
  bar.style.setProperty('--titlebar-clamp-right', `${barRight - textRight}px`)

  // 额头标题最多能延伸多宽而不压到右上角操作区：仍居中于正文列，但把宽度钳到
  // 「正文中心 → 操作区左沿」的两倍，超了就省略号。这是唯一既保住「居中」、
  // 又避免超长文件名落到模式开关上的办法（实测 1138px + 76 字符名会叠 225px）。
  //
  // 文件名右侧还坐着 ⋯（文件级动作入口）：它是绝对定位、不占标题宽度，所以必须
  // 手动从可用宽度里扣掉它的足迹——否则长名到极限时标题右沿正好顶到 actionsL-14，
  // ⋯ 会被挤出 .titlebar-center 的 overflow:hidden 而消失。
  const actionsG = bar.querySelector<HTMLElement>('.titlebar-actions')
  const moreBtn = bar.querySelector<HTMLElement>('.titlebar-more')
  const moreFootprint = moreBtn ? moreBtn.getBoundingClientRect().width + 6 : 0
  const contentCenter = (textLeft + textRight) / 2
  const winShell = document.documentElement.dataset.shell === 'windows'
  if (actionsG) {
    const actionsL = Math.round(actionsG.getBoundingClientRect().x)
    const maxW = Math.max(0, 2 * (actionsL - 14 - contentCenter - moreFootprint))
    bar.style.setProperty('--titlebar-title-max', `${Math.round(maxW)}px`)
    // 不足一个短文件名时完整收起标题，只留居中的文件菜单；不要露出半个字。
    // Windows 标题左对齐不走居中夹取（见 chrome.css），不能按居中 maxW 隐藏它。
    bar.classList.toggle('title-too-narrow', !winShell && maxW < 96)
  }

  // 顶栏导航的左边缘与正文共用一条竖线。状态行不在这条线上：
  // 它是窗口的元信息，整组贴右下角，左右固定 14px（见 #statusbar）。
  //
  // 之前是三套：状态行贴窗口边（14px）、导航固定 80px、正文随窗口居中（130→600px）。
  // 顶栏后来改成跟着正文列走。状态行试过跟着走，同一屏里多出一条竖线，已经改回去。
  //
  // 试过把顶栏封顶在侧栏宽度（那样宽窗口下导航落在内容区轨道左沿），但正文在轨道内居中，
  // 两者会错开 160px——用户看到的就是「没对齐」。macOS 的红绿灯避让由 CSS 的
  // max(80px, …) 负责，只作用在顶栏上，不在这里掺进来。
  //
  // 唯一的例外是**壳自己放不下**：侧栏停靠时 textLeft ≈ 320（288 侧栏 + 正文内边距），
  // 而顶栏除了这条左沿还要放下 titlebar-lead(97) 与 titlebar-actions(176)。
  // 壳的最小窗口宽 480（见 io/window.rs 的 min_inner_size），这段宽度用户拖得到：
  // 实测 520 溢出 79px、560 溢出 39px、480 溢出 119px——溢出时 .titlebar-actions
  // 越过右沿，连带把文档撑出横向滚动，顶栏右侧的按钮直接被挤出窗口。
  //
  // flex 不会压缩这两个盒子（内容定宽 + min-width:auto），所以必须在取值时让位：
  // 左沿最多让到「壳自己的控件刚好放得下」为止。这与上面 macOS 红绿灯那条
  // max(80px, …) 是同一个例外——对齐是偏好，放得下是底线，窄到两者冲突时保后者。
  // 极窄时顶栏不再与正文列对齐；那时正文本身也快贴到窗口沿了。
  const leadG = bar.querySelector<HTMLElement>('.titlebar-lead')
  const barW = Math.round(barRight - bar.getBoundingClientRect().left)
  const shellNeeds =
    (leadG ? leadG.getBoundingClientRect().width : 0) +
    (actionsG ? actionsG.getBoundingClientRect().width : 0) +
    22 // 右内边距 10 + 一个 gap 的呼吸
  const maxInset = Math.max(14, barW - shellNeeds)
  document.documentElement.style.setProperty(
    '--band-inset',
    `${Math.round(Math.min(Math.max(14, textLeft), maxInset))}px`,
  )

  // 状态行是**窗口**的元信息，整组贴窗口右下角，不与正文列对齐——
  // 所以这里不再算 --band-inset-right：那个变量已无人消费，是重做前的遗留。

  // 右侧操作区宽（含呼吸），供标题夹取区间右端使用；顶栏右端的按钮贴窗口边
  const actions = bar.querySelector<HTMLElement>('.titlebar-actions')
  if (actions) {
    bar.style.setProperty(
      '--titlebar-actions-w',
      `${Math.round(actions.getBoundingClientRect().width) + 22}px`,
    )
  }
}

export function mountTitlebarInset(): () => void {
  const bar = document.getElementById('titlebar')
  const content = document.getElementById('content')
  if (!bar || !content) return () => {}
  const sync = syncTitlebarInset
  let frame: number | undefined
  const schedule = () => {
    if (frame !== undefined) return
    frame = requestAnimationFrame(() => {
      frame = undefined
      sync()
    })
  }

  // 自己校正，而不是在每个可能改变布局的地方补一次调用。
  //
  // 两个观察点，缺一不可：
  //  - 窗口缩放：ResizeObserver 盯正文容器（宽度会变）
  //  - 侧栏开合：**容器尺寸不变**（变的是网格轨道，正文本就固定那么宽），
  //    所以 ResizeObserver 收不到。这时只有 class 会变，用 MutationObserver 盯它。
  //    早期版本只盯容器，结果侧栏一开一合，标题夹取区间还是旧值（实测偏 131px）。
  const ro = new ResizeObserver(schedule)
  ro.observe(content)
  // 只关心会改网格的 class（侧栏停靠等）。is-scrolling 每个滚动都会翻，
  // 跟进去量一遍顶栏等于滚动第一帧必掉。
  const classSig = () =>
    document.documentElement.className
      .split(/\s+/)
      .filter((c) => c && c !== 'is-scrolling')
      .join(' ')
  let lastClassSig = classSig()
  const mo = new MutationObserver(() => {
    const next = classSig()
    if (next === lastClassSig) return
    lastClassSig = next
    schedule()
  })
  mo.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] })
  window.addEventListener('lector:doc-changed', schedule as EventListener)
  // grid 轨道有过渡：动画结束后再校一次，拿到的是终值而不是中间值
  const settle = window.setTimeout(schedule, 360)
  sync()
  return () => {
    ro.disconnect()
    mo.disconnect()
    if (frame !== undefined) cancelAnimationFrame(frame)
    window.clearTimeout(settle)
    window.removeEventListener('lector:doc-changed', schedule as EventListener)
  }
}

/**
 * 顶栏分隔只在滚动后出现：静止时留白更干净，滚动时才需要告诉用户
 * 「内容正从下面穿过」。
 *
 * 监听的是 #content 而不是 window：骨架改成「滚动发生在正文里、顶栏与状态行常驻」
 * 之后，window 永远不滚（domScrolls=false），挂在 window 上等于失效。
 */
export function mountHeaderScrollState(): () => void {
  const bar = document.getElementById('titlebar')
  if (!bar) return () => {}
  const scroller = document.getElementById('content')
  if (!scroller) return () => {}
  let frame: number | undefined
  const update = () => {
    bar.classList.toggle('scrolled', scroller.scrollTop > 4)
  }
  const onScroll = () => {
    if (frame !== undefined) return
    frame = requestAnimationFrame(() => {
      frame = undefined
      update()
    })
  }
  scroller.addEventListener('scroll', onScroll, { passive: true })
  // 换文档后滚动位置归零，状态要跟着复位
  window.addEventListener('lector:doc-changed', update as EventListener)
  update()
  return () => {
    if (frame !== undefined) cancelAnimationFrame(frame)
    scroller.removeEventListener('scroll', onScroll)
    window.removeEventListener('lector:doc-changed', update as EventListener)
  }
}
