import { DEFAULT_SETTINGS, typographyHome } from '@lector/core'
import { t } from './i18n.ts'
import { parseMermaidConfig } from './mermaidConfig.ts'
import { UI_ZOOM_STEPS } from './settings.ts'
import type { SettingsForm } from './settingsForm.ts'
import { bindText, cellRow, groupLabel, h, row, toggleRow } from './settingsRows.ts'
import { mountAppearance } from './themeGallery.ts'
import { Segmented, Slider } from './ui.ts'

export function buildAppearance(appearance: HTMLElement, form: SettingsForm) {
  const initial = form.read()
  const theme = Segmented(initial.theme, [
    { v: 'system', label: t('themeSystem') },
    { v: 'light', label: t('themeLight') },
    { v: 'dark', label: t('themeDark') },
  ], value => form.patch({ theme: value }), form.signal)
  const language = Segmented(initial.language, [
    { v: 'system', label: t('languageSystem') },
    { v: 'zh-CN', label: '中文' },
    { v: 'en', label: 'English' },
  ], value => form.patch({ language: value }), form.signal)
  const zoom = Slider(
    initial.uiZoom, UI_ZOOM_STEPS[0], UI_ZOOM_STEPS[UI_ZOOM_STEPS.length - 1]!, 10,
    uiZoom => form.patch({ uiZoom }), n => n + '%',
    { signal: form.signal, home: DEFAULT_SETTINGS.uiZoom, resetTip: t('sliderResetTip'), stops: UI_ZOOM_STEPS },
  )
  const gallery = h('div', 'settings-gallery')
  const renderGallery = mountAppearance(gallery, {
    signal: form.signal, settings: form.read,
    onThemeMode: value => form.patch({ theme: value }), onReadingTheme: form.readingTheme,
  }, 'settings')
  const galleryRow = row(t('readingTheme'), gallery)
  galleryRow.classList.add('settings-row-stack')

  const css = h('textarea', 'settings-textarea')
  css.rows = 6
  css.placeholder = t('customCssPlaceholder')
  bindText(form, css, s => s.customCss, customCss => form.patch({ customCss }))
  const cssRow = row(t('customCss'), css, t('customCssHint'))
  cssRow.classList.add('settings-row-stack')
  appearance.append(
    groupLabel(t('settingsGroupInterface')), row(t('theme'), theme.root),
    row(t('language'), language.root, t('languageHint')), cellRow(t('uiZoom'), zoom),
    groupLabel(t('settingsGroupGlobalStyle')), galleryRow, groupLabel(t('advanced')), cssRow,
  )

  // 拖动期间最多每帧检查一次画廊。换语言重建时旧面板不能再绘制。
  let frame = 0
  form.signal.addEventListener('abort', () => cancelAnimationFrame(frame), { once: true })
  form.watch(s => {
    theme.set(s.theme)
    language.set(s.language)
    zoom.set(s.uiZoom)
    if (!frame) frame = requestAnimationFrame(() => {
      frame = 0
      renderGallery()
    })
  })
}

export function buildReading(reading: HTMLElement, form: SettingsForm) {
  const initial = form.read()
  const font = Segmented(initial.fontFamily, [
    { v: 'system', label: t('fontSystem') },
    { v: 'serif', label: t('fontSerif') },
  ], fontFamily => form.patch({ fontFamily }), form.signal)
  reading.append(groupLabel(t('settingsGroupTypography')), row(t('readingFont'), font.root))
  form.watch(s => font.set(s.fontFamily))

  function typography(field: 'fontSize' | 'lineHeight' | 'readingWidth', min: number, max: number, step: number) {
    const slider = Slider(
      initial[field], min, max, step, value => form.patch({ [field]: value }),
      n => field === 'lineHeight' ? n.toFixed(2) : n + 'px',
      { signal: form.signal, home: typographyHome(initial)[field], resetTip: t('sliderResetTip') },
    )
    reading.appendChild(cellRow(t(field), slider))
    form.watch(s => {
      slider.set(s[field])
      slider.setHome(typographyHome(s)[field])
    })
  }
  typography('fontSize', 11, 32, 1)
  typography('lineHeight', 1.2, 2.6, 0.05)
  typography('readingWidth', 480, 1600, 16)
}

export function buildEditing(editing: HTMLElement, form: SettingsForm) {
  editing.append(
    groupLabel(t('settingsGroupInput')),
    toggleRow(form, 'autoCharacterPairs', t('autoPairs'), t('autoPairsHint')),
    toggleRow(form, 'showWhitespace', t('showWhitespace')),
  )
}

export function buildMarkdown(markdown: HTMLElement, form: SettingsForm) {
  markdown.append(
    groupLabel(t('markdownExtensions')),
    toggleRow(form, 'math', t('inlineMath')),
    toggleRow(form, 'markHighlight', t('markHighlight')),
    toggleRow(form, 'emojiShortcodes', t('emojiShortcodes')),
    groupLabel(t('whitespaceLineBreaks')),
    toggleRow(form, 'preserveSoftBreaksReading', t('softBreaksReading'), t('softBreaksReadingHint')),
    toggleRow(form, 'preserveSoftBreaksExport', t('softBreaksExport'), t('softBreaksExportHint')),
    groupLabel(t('settingsGroupCodeBlocks')),
    toggleRow(form, 'codeLineNumbers', t('codeLineNumbers')),
    groupLabel(t('settingsGroupMermaid')),
  )
  const mermaidBox = h('textarea', 'settings-textarea')
  mermaidBox.placeholder = t('mermaidConfigPlaceholder')
  mermaidBox.rows = 6
  const mermaidHint = h('div', 'row-hint')
  const mermaidRow = row(t('mermaidConfig'), mermaidBox)
  mermaidRow.classList.add('settings-row-stack', 'settings-mermaid-row')
  mermaidRow.querySelector('.row-text')?.appendChild(mermaidHint)
  const syncMermaidHint = () => {
    // 解析失败时**不**报错到控制台就完事：用户要在这里看到哪一行不对。
    // 图不会跟着坏——坏的 JSON 期间沿用上一份能用的配置（见 mermaidConfig.ts 的 nextUserConfig）。
    const { error } = parseMermaidConfig(mermaidBox.value)
    mermaidHint.dataset.invalid = error ? 'true' : 'false'
    if (error) {
      mermaidHint.textContent = t('mermaidConfigInvalid', { error })
      return
    }
    // `%%{init}%%` 包成 nowrap 的 code token：纯文本下 UAX#14 允许在 %% 和 { 之间断行，
    // 它会断成「%%\n{init}%%」；token 化之后既不断行，也更好认。
    const text = t('mermaidConfigHint')
    const token = '%%{init}%%'
    const at = text.indexOf(token)
    if (at < 0) {
      mermaidHint.textContent = text
      return
    }
    const codeEl = h('code', 'hint-token')
    codeEl.textContent = token
    mermaidHint.replaceChildren(text.slice(0, at), codeEl, text.slice(at + token.length))
  }
  bindText(form, mermaidBox, s => s.mermaidConfig, mermaidConfig => form.patch({ mermaidConfig }))
  let checked: string | undefined
  form.watch(() => {
    if (checked === mermaidBox.value) return
    checked = mermaidBox.value
    syncMermaidHint()
  })
  markdown.appendChild(mermaidRow)
}
