import { iconSvg } from './icons.ts'
import { t } from './i18n.ts'
import { DEFAULT_FIND_OPTIONS, type FindOptions } from './findMatch.ts'
import type { FindResults } from './findResults.ts'
import type { InteractionScope } from './interactionLifecycle.ts'

interface FindActions {
  canReplace: boolean
  change(defer: boolean): void
  move(step: -1 | 1): void
  replace(to: string): void
  close(): void
}

export function mountFindPanel({ signal, own }: InteractionScope, actions: FindActions) {
  const bar = document.createElement('div')
  bar.className = 'find-bar'
  // 三个开关用 Aa / \b / .* 这组符号而不是文字：
  // 它们是查找界面里跨语言通用的写法（VS Code、浏览器都是这套），
  // 翻译成「区分大小写」反而占宽且不一眼可辨。含义交给 tooltip。
  bar.innerHTML = `
    <div class="find-row">
      <button class="find-expand btn-icon" aria-expanded="false" aria-label="${t('findToggleReplace')}">${iconSvg('chevronDown', 16)}</button>
      <input class="find-input" type="text" placeholder="${t('findPlaceholder')}" aria-label="${t('findPlaceholder')}" />
      <div class="find-toggles">
        <button class="find-toggle find-case" data-tip="${t('findCase')}" aria-label="${t('findCase')}" aria-pressed="false">Aa</button>
        <button class="find-toggle find-word" data-tip="${t('findWhole')}" aria-label="${t('findWhole')}" aria-pressed="false">\\b</button>
        <button class="find-toggle find-regex" data-tip="${t('findRegex')}" aria-label="${t('findRegex')}" aria-pressed="false">.*</button>
      </div>
      <div class="find-nav">
        <span class="find-count" aria-live="polite"></span>
        <button class="btn-icon find-prev" aria-label="${t('findPrev')}">${iconSvg('chevronUp', 16)}</button>
        <button class="btn-icon find-next" aria-label="${t('findNext')}">${iconSvg('chevronDown', 16)}</button>
      </div>
      <button class="find-close btn-icon" aria-label="${t('close')}">${iconSvg('close', 16)}</button>
    </div>
    <div class="find-replace-row" hidden>
      <input class="find-replace" type="text" placeholder="${t('replacePlaceholder')}" aria-label="${t('replacePlaceholder')}" />
      <button class="btn btn-ghost find-replaceall">${t('replaceAll')}</button>
    </div>
  `
  const q = bar.querySelector<HTMLInputElement>('.find-input')!
  const count = bar.querySelector<HTMLElement>('.find-count')!
  const rep = bar.querySelector<HTMLInputElement>('.find-replace')!
  const repAll = bar.querySelector<HTMLButtonElement>('.find-replaceall')!
  const close = bar.querySelector<HTMLButtonElement>('.find-close')!
  const expand = bar.querySelector<HTMLButtonElement>('.find-expand')!
  const replaceRow = bar.querySelector<HTMLElement>('.find-replace-row')!
  const prev = bar.querySelector<HTMLButtonElement>('.find-prev')!
  const next = bar.querySelector<HTMLButtonElement>('.find-next')!
  const caseBtn = bar.querySelector<HTMLButtonElement>('.find-case')!
  const wordBtn = bar.querySelector<HTMLButtonElement>('.find-word')!
  const regexBtn = bar.querySelector<HTMLButtonElement>('.find-regex')!

  const opts = { ...DEFAULT_FIND_OPTIONS }
  expand.hidden = !actions.canReplace

  function render({ total, pending, pattern }: FindResults, cursor: number) {
    prev.disabled = next.disabled = total === 0
    repAll.disabled = !actions.canReplace || total === 0 || pending
    repAll.title = pending ? t('findReplacePending') : ''
    if (!pattern.ok && pattern.error !== 'empty') {
      count.textContent = pattern.error === 'risky-regex' ? t('findRiskyRegex') : t('findInvalidRegex')
      count.dataset.bad = 'true'
      return
    }
    delete count.dataset.bad
    count.textContent = total ? t('matchPosition', { i: cursor + 1, n: total }) : pattern.ok ? t('noResults') : ''
  }

  function toggle(btn: HTMLButtonElement, key: keyof FindOptions) {
    btn.addEventListener('click', () => {
      opts[key] = !opts[key]
      btn.setAttribute('aria-pressed', String(opts[key]))
      btn.classList.toggle('active', opts[key])
      actions.change(false)
    }, { signal })
  }

  function focus() {
    q.focus()
    q.select()
  }

  toggle(caseBtn, 'caseSensitive')
  toggle(wordBtn, 'wholeWord')
  toggle(regexBtn, 'regex')
  q.addEventListener('input', () => actions.change(true), { signal })
  next.addEventListener('click', () => actions.move(1), { signal })
  prev.addEventListener('click', () => actions.move(-1), { signal })
  if (actions.canReplace) {
    expand.addEventListener('click', () => {
      replaceRow.hidden = !replaceRow.hidden
      expand.setAttribute('aria-expanded', String(!replaceRow.hidden))
      if (!replaceRow.hidden) rep.focus()
    }, { signal })
    repAll.addEventListener('click', () => actions.replace(rep.value), { signal })
  }
  close.addEventListener('click', actions.close, { signal })
  document.addEventListener('keydown', event => {
    if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return
    if (event.key === 'Enter' && event.target === q) {
      event.preventDefault()
      actions.move(event.shiftKey ? -1 : 1)
    } else if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      actions.close()
    } else if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'f') {
      event.preventDefault()
      focus()
    }
  }, { signal })

  document.body.appendChild(bar)
  own(() => bar.remove())
  return { query: () => q.value, opts, focus, render }
}
