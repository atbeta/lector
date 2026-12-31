import type { EditorSettings } from '@lector/core'
import type { SettingsForm } from './settingsForm.ts'
import { Switch } from './ui.ts'

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, cls = ''): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag)
  if (cls) el.className = cls
  return el
}

let settingLabelSeq = 0

/** 设置行的可见标签同时成为控件的可访问名称。 */
function connectControlLabel(label: HTMLElement, control: HTMLElement): void {
  if (!label.id) label.id = `lector-setting-label-${++settingLabelSeq}`
  const target = control.matches('input, textarea, select, [role="slider"], [role="switch"], [role="group"]')
    ? control
    : control.querySelector<HTMLElement>('input, textarea, select, [role="slider"], [role="switch"], [role="group"]')
  target?.setAttribute('aria-labelledby', label.id)
}

/** 一行设置：标签在左，控件在右。`settings-row` 是搜索过滤的最小单位。 */
export function row(label: string, control: HTMLElement, hint?: string): HTMLElement {
  const r = h('div', 'settings-row')
  const lab = h('div', 'row-text')
  const span = h('span', 'row-label')
  span.textContent = label
  lab.appendChild(span)
  if (hint) {
    const hintEl = h('span', 'row-hint')
    hintEl.textContent = hint
    lab.appendChild(hintEl)
    // 有说明的行：右侧控件对齐到标签那一行，而不是整行垂直居中——
    // 说明文字会一行/两行地变（如图片插入方式），居中会让控件随行高上下跳。
    r.classList.add('has-hint')
  }
  r.append(lab, control)
  connectControlLabel(span, control)
  return r
}

/** 带数值读数的一行（滑块 + 右侧数字）。
 *  必须用 cellRow：滑块的读数是与 root 平级的独立元素（见 ui.ts 的 Slider），
 *  用 row() 只挂 root，数字就永远不显示——用户看不出线停在哪一档。 */
export function cellRow(label: string, slider: { root: HTMLElement; readout: HTMLElement }): HTMLElement {
  const r = h('div', 'settings-row cell')
  const span = h('span', 'row-label')
  span.textContent = label
  r.append(span, slider.root, slider.readout)
  connectControlLabel(span, slider.root)
  return r
}

export function groupLabel(label: string): HTMLElement {
  const el = h('div', 'settings-row-label')
  el.textContent = label
  return el
}

type BooleanField = { [K in keyof EditorSettings]: EditorSettings[K] extends boolean ? K : never }[keyof EditorSettings]

export function toggleRow(form: SettingsForm, field: BooleanField, label: string, hint?: string) {
  const control = Switch(form.read()[field], value => form.patch({ [field]: value }))
  control.dataset.field = field
  form.watch(s => control.set(s[field]))
  return row(label, control, hint)
}

/** 输入时允许末尾空格、半截参数等临时状态；离开输入框时再对齐规范化后的值。 */
export function bindText(
  form: SettingsForm, el: HTMLInputElement | HTMLTextAreaElement,
  read: (settings: EditorSettings) => string, change: (text: string) => void,
) {
  el.spellcheck = false
  const { signal } = form
  el.addEventListener('input', () => change(el.value), { signal })
  el.addEventListener('blur', () => { el.value = read(form.read()) }, { signal })
  form.watch(s => {
    if (document.activeElement !== el) el.value = read(s)
  })
}

export function textField(
  form: SettingsForm, field: 'imageCommand' | 'imageCopyDir' | 'imageCommandArgs' | 'externalAppArgs',
  placeholder = '',
) {
  const el = h('input', 'settings-input')
  el.type = 'text'
  el.dataset.field = field
  el.placeholder = placeholder
  if (field === 'imageCommandArgs' || field === 'externalAppArgs') {
    bindText(form, el, s => s[field].join(' '), text => form.patch({ [field]: text.split(/\s+/).filter(Boolean) }))
  } else {
    bindText(form, el, s => s[field], value => form.patch({ [field]: value }))
  }
  return el
}
