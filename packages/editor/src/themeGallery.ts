// 阅读主题画廊：6 张预览卡 + 明暗分段，顶栏浮层与设置面板共用同一份 DOM 构建。
//
// 设计要点（也是它和「一列下拉框」的区别）：
//   1. 预览卡自己带 data-reading-theme —— 卡片上的纸墨、字体、排版性格都来自
//      reading-themes.css 里那条主题规则，不是另画一张示意图。卡上是什么样，
//      选中后正文就是什么样，两者不可能对不上。
//   2. 卡片排一段真实短正文：字体、行距与「书」的首行缩进可直接比较；
//      规格数字只在当前选中的卡上出现，不让六组参数盖过阅读感受。
//   3. 选中且被逐项微调过时打「已微调」标记：不偷偷把用户改过的数值说成主题值。

import {
  READING_THEMES,
  matchesReadingThemePreset,
  type EditorSettings,
  type ReadingThemeId,
  type ThemeMode,
} from '@lector/core'
import { getLocale, t } from './i18n.ts'
import { Segmented } from './segmented.ts'

interface AppearanceOptions {
  settings: () => EditorSettings
  onThemeMode: (mode: ThemeMode) => void
  onReadingTheme: (id: ReadingThemeId) => void
  signal?: AbortSignal
}

/** 卡片里直接排一段短正文，才能看见字体、行距与首行缩进。 */
interface SampleLine {
  head: string
  link: string
  code: string
  paragraph: string
}
const SAMPLE: { zh: SampleLine; en: SampleLine } = {
  zh: {
    head: '标题',
    link: '链接',
    code: 'code',
    paragraph: '正文 Aa · 阅读不是扫过文字，而是让内容慢慢留下来。',
  },
  en: {
    head: 'Title',
    link: 'link',
    code: 'code',
    paragraph: 'Body Aa · Reading is more than scanning words; it is letting the content settle in.',
  },
}

function pick<T>(v: { zh: T; en: T }): T {
  return getLocale() === 'en' ? v.en : v.zh
}

/**
 * 一张主题卡。导出的原因是设置面板与浮层都要用它，
 * 且 ui-verify 会按 .theme-preview 断言卡片数量与选中态。
 */
export function themeCard(
  id: ReadingThemeId,
  settings: EditorSettings,
  onPick: (id: ReadingThemeId) => void,
  signal?: AbortSignal,
): HTMLButtonElement {
  const theme = READING_THEMES.find((x) => x.id === id)!
  const active = settings.readingTheme === id
  const tweaked = active && !matchesReadingThemePreset(settings)

  const card = document.createElement('button')
  card.type = 'button'
  card.className = 'theme-preview'
  card.dataset.readingTheme = id
  card.setAttribute('aria-pressed', String(active))
  // 预览卡的字体跟着主题走。字体的真身在设置里（--reading-font 由 JS 覆写），
  // 所以这里不能读 CSS 变量，只能按主题标定的 fontFamily 直接指定。
  const serif = theme.preset.fontFamily === 'serif'
  card.style.fontFamily = serif ? 'var(--font-serif)' : 'var(--font-sans)'
  card.style.setProperty('--preview-line-height', String(theme.preset.lineHeight))
  // 卡面已有名称与真实样张，不再用 tooltip 复读。

  const sample = document.createElement('span')
  sample.className = 'theme-preview-sample'
  const s = pick(SAMPLE)
  const head = document.createElement('b')
  head.textContent = s.head
  const link = document.createElement('i')
  link.textContent = s.link
  const code = document.createElement('code')
  code.textContent = s.code
  sample.append(head, link, code)
  const paragraph = document.createElement('span')
  paragraph.className = 'theme-preview-paragraph'
  paragraph.textContent = s.paragraph

  const nameRow = document.createElement('span')
  nameRow.className = 'theme-preview-name'
  const name = document.createElement('b')
  name.textContent = pick(theme.name)
  const en = document.createElement('span')
  en.className = 'theme-preview-en'
  en.textContent = theme.id === 'default' ? '' : theme.name.en
  nameRow.append(name, en)
  if (tweaked) {
    const badge = document.createElement('span')
    badge.className = 'theme-preview-badge'
    badge.textContent = t('themeTweaked')
    badge.dataset.tip = t('themeTweakedTip')
    nameRow.appendChild(badge)
  }

  const spec = document.createElement('span')
  spec.className = 'theme-preview-spec'
  spec.textContent = pick(theme.spec)

  card.append(sample, paragraph, nameRow, spec)
  card.addEventListener('click', () => onPick(id), signal ? { signal } : {})
  return card
}

/**
 * 明暗 + 阅读主题。两轴分开呈现，因为它们是正交的：
 * theme 决定「白天还是晚上」，readingTheme 决定「读起来像什么」。
 * 混成一个列表（「米黄夜间」这类组合项）会立刻变成排列组合地狱。
 */
export function appearanceControls(
  opts: AppearanceOptions,
  // popover：顶栏浮层，自带「主题」行与「阅读主题」小标签；
  // settings：设置面板——那两个标签由面板自己的设置行渲染（同一字级、可搜索），
  // 这里只出卡片网格与说明，避免一块内容两套标题样式。
  variant: 'popover' | 'settings' = 'popover',
): HTMLElement {
  const wrap = document.createElement('div')
  wrap.className = 'appearance'

  if (variant !== 'settings') {
    const modeRow = document.createElement('div')
    modeRow.className = 'appearance-row'
    const modeLabel = document.createElement('span')
    modeLabel.className = 'appearance-label'
    modeLabel.textContent = t('theme')
    const seg = Segmented(
      opts.settings().theme,
      [
        { v: 'system', label: t('themeSystem') },
        { v: 'light', label: t('themeLight') },
        { v: 'dark', label: t('themeDark') },
      ],
      opts.onThemeMode,
      opts.signal,
    )
    seg.root.setAttribute('aria-label', t('theme'))
    modeRow.append(modeLabel, seg.root)
    wrap.appendChild(modeRow)

    const themeLabel = document.createElement('div')
    themeLabel.className = 'appearance-group-label'
    themeLabel.textContent = t('readingTheme')
    wrap.appendChild(themeLabel)
  }

  const grid = document.createElement('div')
  grid.className = 'theme-grid'
  for (const th of READING_THEMES) {
    grid.appendChild(themeCard(th.id, opts.settings(), opts.onReadingTheme, opts.signal))
  }
  wrap.appendChild(grid)

  const hint = document.createElement('p')
  hint.className = 'appearance-hint'
  hint.textContent = t('readingThemeHint')
  wrap.appendChild(hint)

  return wrap
}

/**
 * 重建画廊（换主题后要重画选中态与「已微调」标记）。
 *
 * 两种调用方式都支持：
 *   - 直接调用 render()：只在「与画廊有关的东西」真的变了时才重建
 *     （主题 id / 字体 / 字号 / 行距 / 栏宽），拖动滑块时不会每像素重建一次 DOM；
 *   - render(true)：强制重建（首次渲染用）。
 * 返回值就是 render 本身，方便调用方挂在设置变更通知上。
 */
export function mountAppearance(
  host: HTMLElement,
  opts: AppearanceOptions,
  variant: 'popover' | 'settings' = 'popover',
): (force?: boolean) => void {
  // 每次替换只保留当前画廊的监听和指示器观察器，滑块与面板的生命周期更长。
  let generation: AbortController | undefined
  opts.signal?.addEventListener('abort', () => generation?.abort(), { once: true })
  let sig = ''
  const render = (force = false) => {
    if (opts.signal?.aborted) return
    const s = opts.settings()
    const mode = variant === 'popover' ? s.theme : ''
    const next = [mode, s.readingTheme, s.fontFamily, s.fontSize, s.lineHeight, s.readingWidth].join('|')
    if (!force && next === sig) return
    sig = next
    generation?.abort()
    generation = new AbortController()
    host.replaceChildren(appearanceControls({ ...opts, signal: generation.signal }, variant))
  }
  render(true)
  return render
}
