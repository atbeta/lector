// 左侧停靠侧栏：当前文档的目录。
//
// 宽窗口里大纲与正文并排；窗口变窄时先暂时收起大纲，把宽度还给正文和顶栏。
// 自动收起不改写用户保存的开合偏好，窗口重新变宽时会恢复；用户在窄窗口里
// 明确点开关仍可打开，只是下一次跨越紧凑阈值时会再次自动让位。
// 任意宽度都不退成覆盖正文的浮层：正文始终是主角。

import { t } from './i18n.ts'

const LS_KEY = 'lector-sidebar'
/** 侧栏宽度的默认值。必须与 base.css 的 `--sidebar-w` 初值一致。 */
export const SIDEBAR_W = 288
/** 宽度可调区间：窄到 200 还能读标题，宽到 420 之后再宽就只剩空白了。 */
const W_MIN = 200
const W_MAX = 420
const W_KEY = 'lector-sidebar-w'

export type SidebarMode = 'docked' | 'hidden'

export interface Sidebar {
  readonly el: HTMLElement
  readonly body: HTMLElement
  isOpen(): boolean
  setOpen(open: boolean): void
  toggle(): void
  mode(): SidebarMode
  sync(): void
}

function readPref(): boolean | null {
  try {
    const v = localStorage.getItem(LS_KEY)
    return v === null ? null : v === 'open'
  } catch {
    return null
  }
}

function writePref(open: boolean): void {
  try {
    localStorage.setItem(LS_KEY, open ? 'open' : 'closed')
  } catch {
    /* 忽略持久化失败 */
  }
}

function clampW(n: number): number {
  return Math.min(W_MAX, Math.max(W_MIN, Math.round(n)))
}

function readWidthPref(): number {
  try {
    const v = Number.parseInt(localStorage.getItem(W_KEY) ?? '', 10)
    return Number.isFinite(v) ? clampW(v) : SIDEBAR_W
  } catch {
    return SIDEBAR_W
  }
}

function writeWidthPref(w: number): void {
  try {
    localStorage.setItem(W_KEY, String(w))
  } catch {
    /* 忽略持久化失败 */
  }
}

export function createSidebar(opts: { onToggle?: (open: boolean) => void; signal?: AbortSignal } = {}): Sidebar {
  const el = document.createElement('aside')
  el.className = 'sidebar'
  el.id = 'sidebar'
  el.setAttribute('aria-label', t('outlineTitle'))

  // 启动期压制网格过渡：body.app 的 grid-template-columns 带过渡，而停靠类与宽度
  // 变量都是本次初始化里首次应用——不压的话开窗会看到侧栏从 0 播一段变宽动画。
  // 首帧直接就位；双 rAF 后移除，之后的开合/拖拽照常过渡。
  const root = document.documentElement
  root.classList.add('sidebar-boot')

  // 初始形态：用户明确选过就听用户的；否则宽窗口默认展开（阅读器里目录默认可见更实用），
  // 窄窗口默认收起——窄窗口里正文与侧栏互相挤，不该自己弹出来抢宽度。
  // 宽度先于下边的把手初始化：把手一建出来就要把当前值写进 aria-valuenow。
  const pref = readPref()
  let width = readWidthPref()
  let open = pref ?? window.innerWidth >= dockMin()
  let wasCompact = window.innerWidth < compactDockMin()
  let autoCollapsed = open && wasCompact

  function applyWidth(w: number): void {
    width = clampW(w)
    document.documentElement.style.setProperty('--sidebar-w', `${width}px`)
  }
  applyWidth(width)

  /**
   * 停靠所需的最小窗口宽度：侧栏 + 正文列 + 两侧留白。
   * 用于首次打开时决定默认形态；完整预设栏宽放得下，才默认展开。
   */
  function dockMin(): number {
    const reading = Number.parseInt(
      getComputedStyle(document.documentElement).getPropertyValue('--reading-max-w'),
      10,
    )
    return width + (Number.isFinite(reading) && reading > 0 ? reading : 800) + 150
  }

  /** 拖动窗口时的紧凑阈值：正文可以缩窄，但不能被侧栏挤成一条。 */
  function compactDockMin(): number {
    return width + 600
  }

  function mode(): SidebarMode {
    return open && !autoCollapsed ? 'docked' : 'hidden'
  }

  // 不再挂「大纲」标题行。顶栏按钮已经点明这是目录，栏里又只有标题列表，
  // 再印一遍和当初那个「节数」一样，是常驻噪音。aside 的 aria-label 留给读屏。
  const body = document.createElement('div')
  body.className = 'sidebar-body'
  el.append(body)

  // ───────────── 宽度把手 ─────────────
  // 侧栏宽度是「这份文档要看多少目录」的偏好，一个固定值总有一半人嫌宽或嫌窄，
  // 所以做成可拖拽。范围 200–420：再窄标题读不全，再宽正文就被推出去了。
  // 双击复位、方向键微调（键盘可达），宽度存 localStorage。
  const grip = document.createElement('div')
  grip.className = 'sidebar-grip'
  grip.setAttribute('role', 'separator')
  grip.setAttribute('aria-orientation', 'vertical')
  grip.setAttribute('aria-label', t('sidebarResizeTip'))
  grip.setAttribute('aria-valuemin', String(W_MIN))
  grip.setAttribute('aria-valuemax', String(W_MAX))
  grip.tabIndex = 0
  grip.dataset.tip = t('sidebarResizeTip')
  el.appendChild(grip)

  let dragStartX = 0
  let dragStartW = 0

  const onGripDown = (e: PointerEvent) => {
    dragStartX = e.clientX
    dragStartW = width
    grip.setPointerCapture(e.pointerId)
    document.documentElement.classList.add('sidebar-resizing')
    e.preventDefault()
  }
  const onGripMove = (e: PointerEvent) => {
    if (!grip.hasPointerCapture(e.pointerId)) return
    applyWidth(dragStartW + (e.clientX - dragStartX))
    // 宽度变了，类名与 aria 值跟着同步
    apply()
  }
  const onGripUp = (e: PointerEvent) => {
    if (grip.hasPointerCapture(e.pointerId)) grip.releasePointerCapture(e.pointerId)
    document.documentElement.classList.remove('sidebar-resizing')
    writeWidthPref(width)
    apply()
  }
  const onGripKey = (e: KeyboardEvent) => {
    const step = e.key === 'ArrowLeft' ? -16 : e.key === 'ArrowRight' ? 16 : 0
    if (step === 0) return
    e.preventDefault()
    applyWidth(width + step)
    writeWidthPref(width)
    grip.setAttribute('aria-valuenow', String(width))
    apply()
  }
  const onGripReset = () => {
    applyWidth(SIDEBAR_W)
    writeWidthPref(width)
    grip.setAttribute('aria-valuenow', String(width))
    apply()
  }
  const listener = opts.signal ? { signal: opts.signal } : undefined
  grip.addEventListener('pointerdown', onGripDown, listener)
  grip.addEventListener('pointermove', onGripMove, listener)
  grip.addEventListener('pointerup', onGripUp, listener)
  grip.addEventListener('pointercancel', onGripUp, listener)
  grip.addEventListener('keydown', onGripKey, listener)
  grip.addEventListener('dblclick', onGripReset, listener)
  grip.setAttribute('aria-valuenow', String(width))

  // 插在正文之前：骨架顺序 = 顶栏 / 侧栏 / 正文 / 状态行（见 index.html 注释）
  const content = document.getElementById('content')
  content?.parentElement?.insertBefore(el, content)

  // 初始形态见文件上方（width / open / dockMin 都在 el 建好之后紧跟着算）

  // 关闭时的延迟隐藏定时器：轨道过渡走完才真正 hidden（见 apply）
  let hideTimer: ReturnType<typeof setTimeout> | undefined

  function apply(): void {
    const m = mode()
    const visible = m === 'docked'
    const root = document.documentElement
    root.classList.toggle('sidebar-docked', visible)
    if (visible) {
      // 开：立刻显示，内容由变宽的轨道逐步揭示（body 锁宽不重排，见 chrome.css）
      clearTimeout(hideTimer)
      el.removeAttribute('hidden')
      el.setAttribute('aria-hidden', 'false')
    } else {
      el.setAttribute('aria-hidden', 'true')
      // 关：不能立刻 hidden——内容会瞬间消失，只剩一条空轨道在收缩，看着像闪断。
      // 让轨道过渡先把侧栏收进去，走完再真正隐藏。
      clearTimeout(hideTimer)
      hideTimer = setTimeout(() => {
        if (mode() === 'hidden') el.setAttribute('hidden', '')
      }, 240)
    }
    grip.setAttribute('aria-valuenow', String(width))
  }

  function setOpen(next: boolean): void {
    autoCollapsed = false
    if (open === next) {
      apply()
      opts.onToggle?.(mode() === 'docked')
      return
    }
    open = next
    writePref(open)
    apply()
    opts.onToggle?.(mode() === 'docked')
  }

  function sync(): void {
    const before = mode()
    const isCompact = window.innerWidth < compactDockMin()
    if (isCompact && !wasCompact) {
      if (open) autoCollapsed = true
    } else if (!isCompact && wasCompact) {
      autoCollapsed = false
    }
    wasCompact = isCompact
    apply()
    const after = mode()
    if (before !== after) opts.onToggle?.(after === 'docked')
  }

  apply()
  // 初始状态也要通知一次，否则按钮的亮/灭与实际不符
  opts.onToggle?.(mode() === 'docked')
  // 首帧绘制后恢复过渡，不依赖用户第一次开合侧栏。
  let frame = requestAnimationFrame(() => {
    frame = requestAnimationFrame(() => root.classList.remove('sidebar-boot'))
  })
  opts.signal?.addEventListener('abort', () => {
    cancelAnimationFrame(frame)
    clearTimeout(hideTimer)
    root.classList.remove('sidebar-boot', 'sidebar-docked', 'sidebar-resizing')
    el.remove()
  }, { once: true })

  return {
    el,
    body,
    isOpen: () => mode() === 'docked',
    setOpen,
    toggle: () => setOpen(mode() === 'hidden'),
    mode,
    sync,
  }
}
