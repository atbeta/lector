import { t } from './i18n.ts'

export type DialogAction = { id: string; label: string; primary?: boolean; danger?: boolean }

let dialogTitleSeq = 0
/** 叠层模态栈：只有栈顶弹窗接管 Tab，避免底层弹窗把焦点从上层确认框抢回去。 */
const focusTrapStack: HTMLElement[] = []

/** 所有模态卡共用的语义：角色、模态状态与可见标题关联。 */
export function prepareDialog(card: HTMLElement, title: HTMLElement): void {
  card.setAttribute('role', 'dialog')
  card.setAttribute('aria-modal', 'true')
  if (!title.id) title.id = `lector-dialog-title-${++dialogTitleSeq}`
  card.setAttribute('aria-labelledby', title.id)
}

/**
 * 把 Tab 留在模态卡里，关闭后把焦点还给打开前的位置。
 * Esc 与提交语义仍由各个面板自己决定，这里只管理焦点生命周期。
 */
export function trapDialogFocus(card: HTMLElement, initial?: HTMLElement | null): () => void {
  const restore = document.activeElement instanceof HTMLElement ? document.activeElement : null
  card.tabIndex = -1
  focusTrapStack.push(card)
  const focusable = (): HTMLElement[] =>
    [...card.querySelectorAll<HTMLElement>(
      'a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])',
    )].filter((el) => el.getClientRects().length > 0)
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== 'Tab' || focusTrapStack[focusTrapStack.length - 1] !== card) return
    const items = focusable()
    if (items.length === 0) {
      e.preventDefault()
      card.focus()
      return
    }
    const first = items[0]!
    const last = items[items.length - 1]!
    const active = document.activeElement
    if (e.shiftKey && (active === first || !card.contains(active))) {
      e.preventDefault()
      last.focus()
    } else if (!e.shiftKey && (active === last || !card.contains(active))) {
      e.preventDefault()
      first.focus()
    }
  }
  document.addEventListener('keydown', onKey, true)
  const frame = requestAnimationFrame(() => {
    if (focusTrapStack.at(-1) !== card || card.contains(document.activeElement)) return
    ;(initial ?? focusable()[0] ?? card).focus({ preventScroll: true })
  })
  let disposed = false
  return () => {
    if (disposed) return
    disposed = true
    cancelAnimationFrame(frame)
    document.removeEventListener('keydown', onKey, true)
    const idx = focusTrapStack.lastIndexOf(card)
    if (idx !== -1) focusTrapStack.splice(idx, 1)
    if (restore?.isConnected) restore.focus({ preventScroll: true })
  }
}

/** 简易模态：点按钮、点遮罩或 Escape 关闭。 */
export function showDialog(opts: {
  title: string
  body: string
  actions: DialogAction[]
}): Promise<string | null> {
  return new Promise((resolve) => {
    const backdrop = document.createElement('div')
    backdrop.className = 'modal-backdrop'
    const card = document.createElement('div')
    card.className = 'modal-card dialog-card'
    const header = document.createElement('div')
    header.className = 'modal-header'
    const h = document.createElement('h2')
    h.className = 'modal-title'
    h.textContent = opts.title
    header.appendChild(h)
    const body = document.createElement('p')
    body.className = 'dialog-body'
    body.textContent = opts.body
    const footer = document.createElement('div')
    footer.className = 'modal-footer'
    let releaseFocus: () => void = () => {}
    const finish = (id: string | null) => {
      document.removeEventListener('keydown', onKey)
      backdrop.remove()
      releaseFocus()
      resolve(id)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        finish(null)
      }
    }
    for (const a of opts.actions) {
      const btn = document.createElement('button')
      btn.type = 'button'
      // 次要/危险键用 ghost（有描边）：三个键里两个光秃秃、一个实心，读起来是拼凑的。
      btn.className = a.primary ? 'btn btn-primary' : 'btn btn-ghost'
      if (a.danger) btn.classList.add('btn-danger')
      btn.textContent = a.label
      btn.addEventListener('click', () => finish(a.id))
      footer.appendChild(btn)
    }
    card.append(header, body, footer)
    prepareDialog(card, h)
    backdrop.appendChild(card)
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) finish(null)
    })
    document.addEventListener('keydown', onKey)
    document.body.appendChild(backdrop)
    // 默认焦点：危险动作（danger: true）绝不能默认获焦，否则回车即毁数据。
    // 没有危险动作时：先 primary（语义上的「确认」），再第一个普通按钮。
    const buttons = [...footer.querySelectorAll<HTMLButtonElement>('button')]
    const safe = (b: HTMLButtonElement) => !b.classList.contains('btn-danger')
    const initial = buttons.find(safe) ?? buttons[0]
    releaseFocus = trapDialogFocus(card, initial)
  })
}

export async function confirmDiscard(): Promise<boolean> {
  const id = await showDialog({
    title: t('discardTitle'),
    body: t('discardBody'),
    actions: [
      { id: 'cancel', label: t('cancel'), primary: true },
      { id: 'discard', label: t('discardConfirm'), danger: true },
    ],
  })
  return id === 'discard'
}

/** 带输入框的小模态：确认返回输入值；取消 / Esc / 点遮罩返回 null。 */
export function showPrompt(opts: { title: string; value: string }): Promise<string | null> {
  return new Promise((resolve) => {
    const backdrop = document.createElement('div')
    backdrop.className = 'modal-backdrop'
    const card = document.createElement('div')
    card.className = 'modal-card dialog-card'
    const header = document.createElement('div')
    header.className = 'modal-header'
    const h = document.createElement('h2')
    h.className = 'modal-title'
    h.textContent = opts.title
    header.appendChild(h)
    const input = document.createElement('input')
    input.type = 'text'
    input.className = 'dialog-input'
    input.value = opts.value
    input.spellcheck = false
    input.setAttribute('aria-label', opts.title)
    let releaseFocus: () => void = () => {}
    let done = false
    const finish = (v: string | null) => {
      if (done) return
      done = true
      document.removeEventListener('keydown', onKey)
      backdrop.remove()
      releaseFocus()
      resolve(v)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        finish(null)
      }
    }
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.isComposing) {
        e.preventDefault()
        finish(input.value)
      }
    })
    const footer = document.createElement('div')
    footer.className = 'modal-footer'
    const cancelBtn = document.createElement('button')
    cancelBtn.type = 'button'
    cancelBtn.className = 'btn btn-ghost'
    cancelBtn.textContent = t('cancel')
    cancelBtn.addEventListener('click', () => finish(null))
    const okBtn = document.createElement('button')
    okBtn.type = 'button'
    okBtn.className = 'btn btn-primary'
    okBtn.textContent = t('done')
    okBtn.addEventListener('click', () => finish(input.value))
    footer.append(cancelBtn, okBtn)
    card.append(header, input, footer)
    prepareDialog(card, h)
    backdrop.appendChild(card)
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) finish(null)
    })
    document.addEventListener('keydown', onKey)
    document.body.appendChild(backdrop)
    releaseFocus = trapDialogFocus(card, input)
    requestAnimationFrame(() => input.select())
  })
}

export async function chooseConflict(): Promise<'overwrite' | 'reload' | null> {
  const id = await showDialog({
    title: t('conflictTitle'),
    body: t('conflictBody'),
    actions: [
      { id: 'cancel', label: t('cancel'), primary: true },
      { id: 'reload', label: t('conflictReload') },
      { id: 'overwrite', label: t('conflictOverwrite'), danger: true },
    ],
  })
  if (id === 'overwrite' || id === 'reload') return id
  return null
}
