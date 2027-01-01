import { h } from './domElement.ts'

export type SwitchEl = HTMLElement & {
  set: (v: boolean) => void
  setDisabled: (v: boolean) => void
}

/** 禁用时仍同步生效值。只有用户切换才回写设置。 */
export function Switch(
  checked: boolean,
  onChange: (v: boolean) => void,
  { disabled = false, signal }: { disabled?: boolean; signal?: AbortSignal } = {},
): SwitchEl {
  const box = h('label', 'switch')
  const track = h('span', 'switch-track')
  box.appendChild(track)
  box.setAttribute('role', 'switch')
  box.tabIndex = 0

  function set(value: boolean) {
    if (signal?.aborted) return
    checked = value
    track.classList.toggle('on', value)
    box.setAttribute('aria-checked', String(value))
  }

  function setDisabled(value: boolean) {
    if (signal?.aborted) return
    disabled = value
    box.classList.toggle('is-disabled', value)
    box.setAttribute('aria-disabled', String(value))
  }

  function toggle(event: Event) {
    if (event.defaultPrevented) return
    event.preventDefault()
    if (disabled) return
    set(!checked)
    onChange(checked)
  }

  const events = signal ? { signal } : {}
  box.addEventListener('click', toggle, events)
  box.addEventListener('keydown', event => {
    if (event.isComposing || (event.key !== ' ' && event.key !== 'Enter')) return
    if (event.repeat) event.preventDefault()
    else toggle(event)
  }, events)
  set(checked)
  setDisabled(disabled)
  return Object.assign(box, { set, setDisabled })
}
