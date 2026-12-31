import { mergeMermaidConfig, nextUserConfig } from './mermaidConfig.ts'
import { getSettings } from './settings.ts'

export type MermaidMode = 'light' | 'dark'

export interface MermaidTheme {
  /** 导出用一次性配置，不能复用或覆盖预览的初始化标记。 */
  key: string | null
  config: Record<string, unknown>
}

/** 解析颜色（rgb(79 70 229) / rgb(79,70,229) / #4f46e5 均可）。 */
function parseRgb(color: string): [number, number, number] {
  if (color.startsWith('#')) {
    const h = color.slice(1)
    const full = h.length === 3 ? h.split('').map((c) => c + c).join('') : h
    return [
      parseInt(full.slice(0, 2), 16),
      parseInt(full.slice(2, 4), 16),
      parseInt(full.slice(4, 6), 16),
    ]
  }
  const n = color.match(/[\d.]+/g) ?? ['0', '0', '0']
  return [Number(n[0]), Number(n[1]), Number(n[2])]
}

/** 把 a 往 b 混 ratio（0=a 原样，1=全 b），返回 rgb() 串。 */
function mixColor(a: string, b: string, ratio: number): string {
  const ca = parseRgb(a)
  const cb = parseRgb(b)
  const ch = (i: number): number => Math.round(ca[i]! + (cb[i]! - ca[i]!) * ratio)
  return `rgb(${ch(0)}, ${ch(1)}, ${ch(2)})`
}

function themeVariablesFor(theme: MermaidMode): Record<string, string> {
  const dark = theme === 'dark'
  const style = typeof document === 'undefined' ? null : getComputedStyle(document.documentElement)
  const token = (name: string) => style?.getPropertyValue(name).trim()
  const t = (name: string, fallback: string) => {
    const raw = token(name)
    return raw ? `rgb(${raw})` : fallback
  }
  const card = t('--card', dark ? '#202020' : '#ffffff')
  const ink = t('--foreground', dark ? '#f4f4f6' : '#101014')
  const line = t('--muted-foreground', dark ? '#9e9ea8' : '#5c5c66')
  const borderStrong = t('--border-strong', dark ? '#7e7b74' : '#8c8880')

  // 强调色随阅读主题变化，节点与分组在纸面底色上轻微着色。
  const diagramAccent = t('--content-accent', dark ? '#8b8bf0' : '#4f46e5')
  const nodeTint = mixColor(card, diagramAccent, dark ? 0.16 : 0.12)
  const clusterTint = mixColor(card, diagramAccent, dark ? 0.08 : 0.06)
  // note 的琥珀调：注释的惯例语义色，与主色区分开。
  const noteBkg = dark ? '#2c2921' : '#fffbeb'
  const noteBorder = dark ? '#4d4636' : '#ecd9a0'
  // 状态图等用到的变体底色：绿（完成/正常）与琥珀（注意）。
  const secondary = dark ? '#1c2a24' : '#ecfdf5'
  const tertiary = noteBkg

  const fontFamily = token('--font-sans') ||
    'Inter, ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif'
  return {
    background: card,
    fontFamily,
    // 流程图 / 状态图 / 大部分图
    primaryColor: nodeTint,
    primaryBorderColor: diagramAccent,
    primaryTextColor: ink,
    lineColor: line,
    textColor: ink,
    nodeBorder: diagramAccent,
    mainBkg: nodeTint,
    secondaryColor: secondary,
    tertiaryColor: tertiary,
    clusterBkg: clusterTint,
    clusterBorder: borderStrong,
    edgeLabelBackground: card,
    titleColor: ink,
    // 时序图
    actorBkg: nodeTint,
    actorBorder: diagramAccent,
    actorTextColor: ink,
    signalColor: line,
    signalTextColor: ink,
    labelBoxBkgColor: card,
    labelBoxBorderColor: diagramAccent,
    labelTextColor: ink,
    loopTextColor: ink,
    noteBkgColor: noteBkg,
    noteBorderColor: noteBorder,
    noteTextColor: ink,
    activationBkgColor: clusterTint,
    activationBorderColor: diagramAccent,
    // 类图
    classText: ink,
  }
}

/** 导出图用的字体：Inter 后面跟上系统里的中文字体，SVG 当图片画进画布时中文才不会丢。 */
const EXPORT_FONT_FALLBACK = '"PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans SC", sans-serif'

export function mermaidExportFontStack(base: string): string {
  const trimmed = base.trim().replace(/,+\s*$/, '')
  if (!trimmed) return EXPORT_FONT_FALLBACK
  if (trimmed.includes('PingFang SC')) return trimmed
  return `${trimmed}, ${EXPORT_FONT_FALLBACK}`
}

/**
 * 导出必须是 SVG 文字，不能是 foreignObject 里的 HTML，否则画成 PNG 会丢字
 *（canvas 被污染，toBlob 直接失败）。根上的 htmlLabels 压过图类型自己的开关。
 * 少数图（journey）不认这个开关，仍出 foreignObject；它们的 <switch> 里另带一个
 * <text> 回退，导出时由 mermaidExport 的 stripForeignObjects 摘掉即可。
 */
export function forceTextLabels(config: Record<string, unknown>): Record<string, unknown> {
  return { ...config, htmlLabels: false }
}

let lastGood: ReturnType<typeof nextUserConfig> = { config: null, signature: '' }

/** 在入队前取齐纸墨、用户配置和导出选项。排队期间设置可以继续变化。 */
export function captureMermaidTheme(theme: MermaidMode, mode: 'preview' | 'export'): MermaidTheme {
  lastGood = nextUserConfig(getSettings().mermaidConfig ?? '', lastGood)
  return buildMermaidTheme(theme, mode, lastGood.config ?? {})
}

export function buildMermaidTheme(
  theme: MermaidMode,
  mode: 'preview' | 'export',
  user: Record<string, unknown>,
): MermaidTheme {
  const vars = themeVariablesFor(theme)
  // 用户选了内置主题时只保留字体。明确指定了局部变量时，仍以阅读主题为底逐层合并。
  const userTheme = typeof user.theme === 'string' && user.theme.trim() !== ''
  const userVars = typeof user.themeVariables === 'object' && user.themeVariables !== null
  const baseVars = userTheme && !userVars ? { fontFamily: vars.fontFamily } : vars
  const config = mergeMermaidConfig({
    startOnLoad: false,
    securityLevel: 'strict',
    suppressErrorRendering: true,
    theme: theme === 'dark' ? 'dark' : 'default',
    themeVariables: baseVars,
  }, user)
  if (mode === 'export') {
    // 用户指定的字体排在前面，导出仍需保留中文回退字体。
    const variables = config.themeVariables as Record<string, unknown> | null
    const font = variables?.fontFamily
    config.themeVariables = {
      ...variables,
      fontFamily: mermaidExportFontStack(typeof font === 'string' ? font : vars.fontFamily ?? ''),
    }
    return { key: null, config: forceTextLabels(config) }
  }
  return { key: JSON.stringify(config), config }
}

export function currentMermaidMode(): MermaidMode {
  return typeof document !== 'undefined' && document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light'
}

/** 设置订阅早于正文挂载。字号等排版设置也会改变图中文字的测量结果。 */
export function mermaidRenderSignature(): string {
  const { fontSize, fontFamily, lineHeight, readingTheme, customCss } = getSettings()
  const { key } = captureMermaidTheme(currentMermaidMode(), 'preview')
  return JSON.stringify([key, fontSize, fontFamily, lineHeight, readingTheme, customCss])
}
