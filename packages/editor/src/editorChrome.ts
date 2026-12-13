import { countBlocks, countWordsApprox, formatCount, readingMinutes } from '@lector/core'
import { bindTitlebar, shellSupportsPdfExport, exportPdf, savePdfDialog, exportPdfTo, detectEnv } from '@lector/shell-web'
import { baseName } from './paths.ts'
import { iconSvg } from './icons.ts'
import { t, getLocale } from './i18n.ts'
import { showDialog } from './dialog.ts'
import { getSettings, setThemeMode } from './settings.ts'
import { showToast } from './feedback.ts'
import { setWindowDocName } from './windowTitle.ts'
import type { DocumentSession } from './documentSession.ts'

// ───────────── 三视图模式 read / edit / source ─────────────
//
// 默认 read——多数场景是「读」不是「改」。
//
// read:   只读预览。点块不进编辑；mermaid / 图片点开放大。
// edit:   预览 + 点块就地编辑（改哪块点哪块）。这是「顺手能改」的主路径。
// source: 全篇一个等宽 CodeMirror，看到的就是会写回磁盘的原文。
//
// 三档**常驻**在顶栏右侧的分段控件里，当前档一眼可见。
// 旧版是一个三态循环按钮，按钮上画的是「下一个模式」的图标，用户永远要猜
// 「我现在在哪一档」；而且第三档叫「分屏」——屏幕上并没有第二条栏，
// 名字在承诺一件不存在的事。名字与档位一起改掉：阅读 / 编辑 / 源码。
// 宽窗口显示图标与名称，窄窗口只留图标；名字始终在悬停和读屏里。
// 状态走 html[data-mode]——样式 / 点击 / 快捷键都只看这一个属性。
// 快捷键：⌘1 / ⌘2 / ⌘3 直选，⌘E 循环。
export type ViewMode = 'read' | 'edit' | 'source'

/** 顺序 = 分段控件里的顺序 = ⌘1/⌘2/⌘3 的顺序。 */
export const VIEW_MODES: readonly ViewMode[] = ['read', 'edit', 'source']
const VIEW_ICON: Record<ViewMode, string> = { read: 'book', edit: 'pencil', source: 'code' }

function viewLabel(m: ViewMode): string {
  return m === 'read' ? t('modeLabelRead') : m === 'edit' ? t('modeLabelEdit') : t('modeLabelSource')
}

function nextViewMode(m: ViewMode): ViewMode {
  return VIEW_MODES[(VIEW_MODES.indexOf(m) + 1) % VIEW_MODES.length]!
}

/** 源码档整篇文本的状态行。不走 mdast：打字时不能整篇重解析。 */
function liveSourceStats(text: string): { words: number; chars: number; lines: number } {
  let newlines = 0
  let chars = 0
  for (const ch of text) {
    chars++
    if (ch === '\n') newlines++
  }
  return {
    words: countWordsApprox(text),
    chars,
    lines: text.length === 0 ? 0 : newlines + 1,
  }
}

function liveHeadingCount(text: string): number {
  let n = 0
  for (const line of text.split('\n')) {
    if (/^#{1,6}[ \t]/.test(line)) n++
  }
  return n
}

interface EditorChromeDeps {
  getSession(): Readonly<DocumentSession>
  isLarge(): boolean
  getLargeInfo(): { bytes: number; totalLines: number; words: number | null }
  defocus(): void
  render(): Promise<void>
  /** 源码档整篇 CM 的当前文本。不在源码档时是 null，状态行继续按块算。 */
  sourcePlainText(): string | null
}

export function createEditorChrome({
  getSession,
  isLarge,
  getLargeInfo,
  defocus,
  render,
  sourcePlainText,
}: EditorChromeDeps) {
  const contentEl = document.getElementById('content')!
  const dirtyDot = document.getElementById('dirty-dot')!
  const fileNameEl = document.getElementById('file-name')!

  const openBtn = document.getElementById('open-btn')!
  const saveBtn = document.getElementById('save-btn') as HTMLButtonElement
  const modeSwitchEl = document.getElementById('mode-switch')!
  const appearanceBtn = document.getElementById('appearance-btn')!
  const settingsBtn = document.getElementById('settings-btn')!
  const outlineBtn = document.getElementById('outline-btn')!
  const statusLeft = document.getElementById('status-left')!
  const statusRight = document.getElementById('status-right')!

  const fileMoreBtn = document.getElementById('file-more-btn') as HTMLButtonElement
  const titlebarEl = document.getElementById('titlebar')

  /** 把文件名写进顶栏：主名 + 弱化的扩展名。 */
  function setTitleName(name: string): void {
    const dot = name.lastIndexOf('.')
    const hasExt = dot > 0 && dot < name.length - 1
    const base = hasExt ? name.slice(0, dot) : name
    const ext = hasExt ? name.slice(dot) : ''
    fileNameEl.replaceChildren()
    fileNameEl.append(document.createTextNode(base))
    if (ext) {
      const span = document.createElement('span')
      span.className = 'titlebar-ext'
      span.textContent = ext
      fileNameEl.append(span)
    }
  }

  let viewMode: ViewMode = 'read'

  /**
   * 分段控件：三档常驻，当前档常亮。
   * 宽窗口直接写出模式名；空间不足时 CSS 收起文字，保留同一组图标。
   */
  function buildModeSwitch(): void {
    modeSwitchEl.replaceChildren()
    modeSwitchEl.setAttribute('role', 'radiogroup')
    modeSwitchEl.setAttribute('aria-label', t('modeAria'))
    for (const m of VIEW_MODES) {
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = 'mode-opt'
      btn.dataset.mode = m
      btn.setAttribute('role', 'radio')
      btn.dataset.tip = viewLabel(m)
      btn.setAttribute('aria-label', viewLabel(m))
      const icon = document.createElement('span')
      icon.className = 'mode-opt-icon'
      icon.innerHTML = iconSvg(VIEW_ICON[m], 15)
      const label = document.createElement('span')
      label.className = 'mode-opt-label'
      label.textContent = viewLabel(m)
      label.setAttribute('aria-hidden', 'true')
      btn.append(icon, label)
      btn.addEventListener('click', () => setViewMode(m))
      modeSwitchEl.appendChild(btn)
    }
  }

  function applyModeUI(): void {
    document.documentElement.dataset.mode = viewMode
    for (const btn of modeSwitchEl.querySelectorAll<HTMLButtonElement>('.mode-opt')) {
      const on = btn.dataset.mode === viewMode
      btn.classList.toggle('active', on)
      btn.setAttribute('aria-checked', String(on))
      // 分段控件是单选组：Tab 落在当前档上
      btn.tabIndex = on ? 0 : -1
    }
    refreshSaveButton()
    renderStatus()
  }

  let statusTimer: ReturnType<typeof setTimeout> | undefined

  /**
   * 打字路径用：状态行数字可以晚一帧，保存按钮不行。
   * 立即版仍走 renderStatus()（开档、切档、侧栏停靠）。
   */
  function scheduleRenderStatus(): void {
    clearTimeout(statusTimer)
    statusTimer = setTimeout(() => {
      statusTimer = undefined
      renderStatusNow()
    }, 160)
  }

  /**
   * 保存按钮：**始终在位**，只在「确实有东西可存」时点亮。
   *
   * 旧版是 read 模式下整个隐藏——于是「编辑过一篇 → ⌘1 切回阅读 → 想存」
   * 时按钮凭空消失。一个会消失的动作按钮比一个灰着的更让人困惑：
   * 用户不知道是自己看错了，还是文档没了。
   *
   * 可用性只跟 dirty 有关，跟视图模式无关：存盘是写文件，不是视图动作。
   */
  function refreshSaveButton(): void {
    const canSave = getSession().dirty
    saveBtn.disabled = !canSave
    // 提示语只描述"这个按钮做什么"：快捷键不属于它的语义（用户要查键位时去键盘面板，
    // 而不是把鼠标停在每个按钮上逐个收集）。
    saveBtn.dataset.tip = canSave ? t('saveAria') : t('saveNothing')
  }

  function setViewMode(next: ViewMode): void {
    // 大文件只有纯文本可编：没有块可渲染，切档只会切出空画面，直接锁在源码档。
    if (isLarge() && next !== 'source') return
    if (viewMode === next) return
    const prev = viewMode
    viewMode = next
    if (next === 'read') {
      // 退出可编辑态：清 focus，否则那个块仍作为 CM 嵌着，下次回 read 还在
      defocus()
    }
    applyModeUI()
    // 源码与预览是两套渲染，来去都要重画
    if (next === 'source' || prev === 'source') void render()
  }

  function toggleMode(): void {
    setViewMode(nextViewMode(viewMode))
  }



  /**
   * 状态行：文档的一行自述。
   *
   * 数字取自「当前会把什么写回磁盘」——脏块用编辑器里的文本、净块用磁盘原文，
   * 所以它和保存后的结果是同一个数，不会出现「状态行说 100 词、保存后变 98」。
   */
  // 状态行上三个可点动作。由 appBindings 注入（那里同时握着 files 与 settings，
  // chrome 不引入它们，避免循环依赖）。没注入时对应项退化成不可点的纯读数。
  let statusActions: {
    onSaveNow?: () => void
    onBackToRead?: () => void
    onZoomReset?: () => void
  } | null = null

  function setStatusActions(next: NonNullable<typeof statusActions>): void {
    statusActions = next
    renderStatus()
  }

  function renderStatus() {
    clearTimeout(statusTimer)
    statusTimer = undefined
    renderStatusNow()
  }

  /**
   * 状态行的存盘项：保存中 > 未保存 > 已保存（带时间） > 已保存（静态，本篇还没存过）。
   * 时间只到分钟、格式随界面语言——状态行不是日志，精度够回答「我存了没有」即可。
   */
  function saveStateText(): string {
    const s = getSession()
    if (s.saving) return t('statSaving')
    if (s.dirty) return t('statUnsaved')
    if (s.savedAt !== null && s.savedAt !== undefined) {
      const time = new Date(s.savedAt).toLocaleTimeString(getLocale(), { hour: '2-digit', minute: '2-digit' })
      return t('statSavedTime', { time })
    }
    return t('statSavedAt')
  }

  function renderStatusNow() {
    // 项目之间补一个空格字符：视觉间隔由 CSS gap 负责，
    // 但读屏与「选中状态行复制」拿到的是 textContent，不能连成一串。
    // 可点项用 <button>：语义正确、Tab/Enter/Space 免费、有焦点环。
    // 仍沿用 .status-item 类——否则项之间的分隔点（.status-item + .status-item::before）会断。
    const item = (
      text: string,
      strong = false,
      action?: { title: string; run?: (() => void) | undefined },
    ) => {
      if (!action?.run) {
        const el = document.createElement('span')
        el.className = 'status-item'
        if (strong) el.dataset.strong = 'true'
        el.textContent = text
        el.append(' ')
        return el
      }
      const el = document.createElement('button')
      el.type = 'button'
      el.className = 'status-item status-item-action'
      if (strong) el.dataset.strong = 'true'
      el.textContent = text
      el.title = action.title
      el.addEventListener('click', () => action.run?.())
      el.append(' ')
      return el
    }

    /**
     * 左组放**窗口级**状态（文档级状态在右组）。界面缩放是唯一一项：
     * 读数是"现在被放大了多少"的可见答案，点击复位——这条快捷键在壳里不可靠
     * （已从键位面板撤下），所以需要一个看得见、点得到的入口。这也是左组存在的理由。
     */
    const renderZoomItem = (): void => {
      const s = getSettings()
      statusLeft.replaceChildren(
        item(`${s.uiZoom}%`, false, { title: t('statusZoomReset'), run: statusActions?.onZoomReset }),
      )
    }
    if (isLarge()) {
      // 大文件不逐键统计字数——那是对几十 MB 全文的扫描，每次按键都做会卡。
      // 只报体积、行数与存盘状态，这是刻意的降级。
      const { bytes, totalLines, words } = getLargeInfo()
      statusLeft.replaceChildren()
      statusRight.replaceChildren()
      statusRight.append(
        item(
          t('statLargeFile', {
            lines: formatCount(totalLines),
            size: (bytes / 1048576).toFixed(1),
          }),
        ),
      )
      // 词数由大文件模式在后台算一次（见 largeDocument.ts 的 countLargeWords），
      // 算完前是 null，不占位——状态行不该为一次后台统计留一个空槽。
      if (words !== null) statusRight.append(item(t('statWords', { n: formatCount(words) })))
      // 保存状态天然可动作：未保存时点一下就是保存（已保存则退化成纯读数）。
      statusRight.append(
        item(saveStateText(), getSession().dirty, {
          title: t('statusSaveNow'),
          run: getSession().dirty ? statusActions?.onSaveNow : undefined,
        }),
      )
      renderZoomItem()
      return
    }
    const blocks = getSession().blocks
    if (blocks.length === 0) {
      statusLeft.replaceChildren()
      statusRight.replaceChildren()
      return
    }
    const parsing = blocks.some((b) => b.kind === 'pending')
    if (parsing) {
      // 尾巴还在解析时不要跑 countBlocks：占位块的 raw 是剩下的好几 MB，
      // 而且词数只覆盖已解析的开头，状态行会一直写着「解析中」。
      // 词数用后台近似值（见 beginWordCount），行数用打开时扫到的总行数。
      const { words, totalLines } = getLargeInfo()
      statusRight.replaceChildren()
      // 行数在打开时就已经扫完。词数还在后台算时先出行数，不拿「解析中」占着状态行。
      if (words !== null) statusRight.append(item(t('statWords', { n: formatCount(words) })))
      if (totalLines > 0) statusRight.append(item(t('statLines', { n: formatCount(totalLines) })))
      else if (words === null) statusRight.append(item(t('statParsing')))
      if (viewMode !== 'read') {
      statusRight.append(
        item(viewLabel(viewMode), true, {
          title: t('statusBackToRead'),
          run: statusActions?.onBackToRead,
        }),
      )
    }
      // 保存状态天然可动作：未保存时点一下就是保存（已保存则退化成纯读数）。
      statusRight.append(
        item(saveStateText(), getSession().dirty, {
          title: t('statusSaveNow'),
          run: getSession().dirty ? statusActions?.onSaveNow : undefined,
        }),
      )
      renderZoomItem()
      return
    }
    const live = sourcePlainText()
    const stats = live === null ? countBlocks(blocks) : liveSourceStats(live)
    const sections = live === null ? blocks.filter((b) => b.kind === 'heading').length : liveHeadingCount(live)
    const minutes = readingMinutes(stats)

    statusRight.replaceChildren()
    if (stats.words === 0) {
      statusRight.append(item(t('statEmpty')))
    } else {
      const fullStats = [
        t('statWords', { n: formatCount(stats.words) }),
        t('statChars', { n: formatCount(stats.chars) }),
        t('statLines', { n: formatCount(stats.lines) }),
        ...(sections > 0 ? [t('statSections', { n: sections })] : []),
        ...(minutes > 0 ? [t('statReading', { n: minutes })] : []),
      ].join(' · ')
      const words = item(t('statWords', { n: formatCount(stats.words) }))
      words.dataset.tip = fullStats
      statusRight.append(words)
      // 阅读档只留阅读相关读数；编辑/源码档用行数替代阅读时长。
      // 完整统计仍挂在词数提示上，不在窄窗口里摆一长串低优先级数字。
      if (viewMode === 'read') {
        if (minutes > 0) statusRight.append(item(t('statReading', { n: minutes })))
      } else {
        statusRight.append(item(t('statLines', { n: formatCount(stats.lines) })))
      }
    }

    // 状态行只写「这份文档现在什么状态」，并且整行贴在窗口右下角。
    //
    // 三条取舍：
    // 1. 不再重复文件名——顶栏就写着它，状态行再说一遍是同一信息出现两次；
    // 2. 不再与正文列左右对齐：状态行是**窗口**的元信息，不是文档的一部分，
    //    跟着正文列走会让同一屏出现三条互相较劲的竖线；
    // 3. 阅读档不写档位标签：阅读是默认态，给默认态挂标签等于常驻一个「你在阅读」的噪音。

    if (viewMode !== 'read') {
      statusRight.append(
        item(viewLabel(viewMode), true, {
          title: t('statusBackToRead'),
          run: statusActions?.onBackToRead,
        }),
      )
    }
    statusRight.append(
      item(saveStateText(), getSession().dirty, {
        title: t('statusSaveNow'),
        run: getSession().dirty ? statusActions?.onSaveNow : undefined,
      }),
    )
    renderZoomItem()
  }

  /**
   * 「现在有没有文档」——没有文档时侧栏整块下线。
   *
   * 初版在空态里仍留着 288px 的侧栏轨道，于是首屏左边是一条空白栏 +
   * 一条竖线，读起来像「这里本该有内容，加载失败了」。首屏是最贵的一屏，
   * 该只有一件事：打开一个文件。
   *
   * 用类而不是直接改 sidebar 的状态：用户的开合偏好要留着——
   * 打开文件后侧栏该按他上次的选择回来，而不是被空态改写成「关」。
   */
  function setDocPresent(present: boolean): void {
    document.documentElement.classList.toggle('no-doc', !present)
  }

  function setDocumentTitle(path: string): void {
    // 文件名拆两段：主名用正文色，扩展名弱化。
    // 阅读器里每份文档都叫 .md，把这个后缀用同样重量写出来，等于在最重要的位置上
    // 放了一段零信息量的字符——它该在，但不该抢眼（同 VS Code / 各编辑器的做法）。
    setTitleName(baseName(path))
    fileNameEl.dataset.untitled = 'false'
    // document.title 与原生窗口标题由 windowTitle.ts 统一写（连同脏指示）
    setWindowDocName(baseName(path))
  }

  function forceSourceMode(): void {
    if (viewMode !== 'source') {
      viewMode = 'source'
      applyModeUI()
    }
  }

  /**
   * 导出 PDF：先退出编辑态（聚焦块显示的是 CM 源码，直接印会把源码印进去）。
   *
   * 三条路径：Windows 壳走静默 PrintToPdf（后台出文件）；macOS 壳没有对等的
   * 静默分页 API，与浏览器预览一起退化到**系统打印对话框**（对话框里自带
   * 「存为 PDF」）——没有静默能力不是没有入口，系统对话框就是 macOS 的导出。
   *
   * 入口从顶栏按钮换成「更多文件操作」菜单——它和「用其他应用打开」一样是低频
   * 出口动作，不该常驻。逻辑本身没动。
   */
  async function runExportPdf(): Promise<void> {
    defocus()
    const name = (fileNameEl.textContent || 'document').replace(/\.md$/i, '')
    try {
      // 大文档先打招呼：导出期间界面会变成打印版式（遮罩只盖准备阶段，
      // 捕获时正文摊平可见），文档越长这状态越久——别让用户以为卡了。
      const textLen = getSession().source?.text.length ?? 0
      if (textLen > 200_000) {
        const go = await showDialog({
          title: t('pdfLargeTitle'),
          body: t('pdfLargeBody', {
            size: formatCount(textLen),
          }),
          actions: [
            { id: 'cancel', label: t('cancelAction') },
            { id: 'go', label: t('pdfLargeContinue') },
          ],
        })
        if (go !== 'go') return
      }
      // 非 Windows 壳（macOS 壳 / 浏览器预览）：系统打印对话框，到此为止。
      const ua = typeof navigator !== 'undefined' ? navigator.userAgent : ''
      if (detectEnv() !== 'shell' || !shellSupportsPdfExport(ua)) {
        await exportPdf(`${name}.pdf`)
        return
      }
      // 时序（0.26.7 教训：所有视觉变化必须在选完路径之后）：
      // 存盘对话框（纯原生窗口，页面不动）→ 翻 light → 等 mermaid 重画
      // → 摊平 + 捕获 → 翻回。翻转必须走 setThemeMode 正规管道：mermaid 的
      // 重画挂在设置通知上，直接改 data-theme 属性它不重画，SVG 里烘着的
      // 深色会原样进纸。浅色 mermaid = default 主题 + 靛蓝主色，白底蓝图。
      const target = await savePdfDialog(`${name}.pdf`)
      if (!target) return
      const mode = getSettings().theme
      const flip = document.documentElement.getAttribute('data-theme') === 'dark'
      try {
        await exportPdfTo(target, t('pdfExporting'), async () => {
          // 翻转在遮罩下进行（0.26.8 教训：翻转让界面「无故变浅」）。
          // 必须走 setThemeMode 正规管道：mermaid 的重画挂在设置通知上，
          // 直接改 data-theme 属性它不重画，SVG 里烘着的深色会原样进纸。
          if (flip) {
            setThemeMode('light')
            // 等 mermaid 重画（250ms 去抖 + SVG 渲染）完成再摊平。
            await new Promise((r) => setTimeout(r, 900))
          }
        })
        showToast(t('pdfSaved'))
      } finally {
        if (flip) setThemeMode(mode)
      }
    } catch (err) {
      showToast(`${t('pdfFailed')}：${String(err)}`)
    }
  }

  /**
   * 文案与图标初始化，与「运行中切换语言」共用同一出口：
   * init 时跑一次，切语言后再跑一次（同值覆盖，不闪）。
   * bindTitlebar 只挂事件、与文案无关，留在 init 里——重复绑定会让
   * 拖拽/双击处理器叠两份。
   */
  function relabel(): void {
    openBtn.innerHTML = iconSvg('folder', 16)
    openBtn.setAttribute('aria-label', t('openAria'))
    openBtn.dataset.tip = t('openAria')
    saveBtn.innerHTML = iconSvg('save', 16)
    saveBtn.setAttribute('aria-label', t('saveAria'))
    saveBtn.dataset.tip = t('saveAria')
    // 保存按钮的禁用态由 refreshSaveButton() 按 dirty 维护（见下）。
    saveBtn.disabled = true
    outlineBtn.innerHTML = iconSvg('outline', 16)
    outlineBtn.setAttribute('aria-label', t('outlineAria'))
    outlineBtn.dataset.tip = t('outlineAria')
  // 「外观」按钮：调色盘——明暗 + 阅读主题都在这里面。之前用「T」（type 图标）
  // 会被误读成文字排版配置；月亮/太阳又只覆盖明暗一半。调色盘是「外观」的通用语言。
  appearanceBtn.innerHTML = iconSvg('palette', 16)
    appearanceBtn.setAttribute('aria-label', t('themeAria'))
    appearanceBtn.dataset.tip = t('themeAria')
    settingsBtn.innerHTML = iconSvg('settings', 16)
    settingsBtn.setAttribute('aria-label', t('settingsAria'))
    settingsBtn.dataset.tip = t('settingsAria')
    openBtn.dataset.tip = t('openAria')
    // 「更多文件操作」：低频文件动作（用其他应用打开 / 导出 PDF / 显示位置 /
    // 的 fileMenuItems() 提供——右键文件名是加速器，这个按钮才是可发现的入口。
    // 的 fileMenuItems() 提供——右键文件名是加速器，这个按钮才是可发现的入口。
    fileMoreBtn.innerHTML = iconSvg('moreHorizontal', 16)
    fileMoreBtn.setAttribute('aria-label', t('moreActions'))
    fileMoreBtn.dataset.tip = t('moreActions')
    dirtyDot.dataset.tip = t('dirtyTitle')
    buildModeSwitch()
    // 初始状态：默认只读。applyModeUI 设好 data-mode / 分段选中态 / 保存按钮。
    applyModeUI()
  }

  function init(): void {
    relabel()
    // 无标题栏：整条顶栏是拖拽区。绑定与双击语义都在 bindTitlebar / chrome.ts，
    // 这里只负责把元素交出去（旧版是一个 .titlebar-drag 覆盖层，已并入顶栏本身）。
    if (titlebarEl) bindTitlebar(titlebarEl)
  }

  return {
    elements: {
      contentEl,
      fileNameEl,
      openBtn,
      saveBtn,
      fileMoreBtn,
      appearanceBtn,
      settingsBtn,
      outlineBtn,
    },
    init,
    relabel,
    runExportPdf,
    getViewMode: () => viewMode,
    setViewMode,
    toggleMode,
    forceSourceMode,
    refreshSaveButton,
    renderStatus,
    scheduleRenderStatus,
    setDocumentTitle,
    setDocPresent,
    setStatusActions,
  }
}

export type EditorChrome = ReturnType<typeof createEditorChrome>
