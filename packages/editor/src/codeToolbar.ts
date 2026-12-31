import { copyText } from './feedback.ts'
import { t } from './i18n.ts'
import { iconSvg } from './icons.ts'

const CODE_WRAP_KEY = 'lector_code_wrap'
let initialized = false

// 同一窗口共享折行偏好。存储不可用时仍以根节点上的实际状态为准。
function initializeWrap() {
  if (initialized) return
  initialized = true
  try {
    document.documentElement.classList.toggle('code-wrap', localStorage.getItem(CODE_WRAP_KEY) === '1')
  } catch {
    // 隐私模式可能禁用本地存储。
  }
}

function syncWrap(button: HTMLElement) {
  const on = document.documentElement.classList.contains('code-wrap')
  button.classList.toggle('is-active', on)
  button.setAttribute('aria-pressed', String(on))
  const tip = on ? t('codeScroll') : t('codeWrap')
  button.setAttribute('aria-label', tip)
  button.dataset.tip = tip
}

function toggleWrap(event: MouseEvent) {
  event.stopPropagation()
  if (!(event.currentTarget instanceof HTMLElement) || !event.currentTarget.isConnected) return
  const on = document.documentElement.classList.toggle('code-wrap')
  try {
    localStorage.setItem(CODE_WRAP_KEY, on ? '1' : '0')
  } catch {
    // 本次会话仍然生效。
  }
  for (const button of document.querySelectorAll<HTMLElement>('.code-wrap-toggle')) syncWrap(button)
}

/** 只复制代码正文，行号、围栏和工具条都不在复制范围内。图表用导出键替代折行键。 */
export function createCodeToolbar(lang: string, getText: () => string, exportButton?: HTMLButtonElement) {
  initializeWrap()
  const bar = document.createElement('div')
  bar.className = 'code-bar'
  if (lang) {
    const label = document.createElement('span')
    label.className = 'code-lang'
    label.textContent = lang
    bar.appendChild(label)
  }

  const wrap = exportButton ? null : document.createElement('button')
  if (wrap) {
    wrap.type = 'button'
    wrap.className = 'code-wrap-toggle'
    wrap.innerHTML = iconSvg('wrap', 14)
    wrap.addEventListener('click', toggleWrap)
    bar.appendChild(wrap)
  } else if (exportButton) {
    bar.appendChild(exportButton)
  }

  const copy = document.createElement('button')
  copy.type = 'button'
  copy.className = 'code-copy'
  copy.setAttribute('aria-label', t('codeCopy'))
  copy.dataset.tip = t('codeCopy')
  bar.appendChild(copy)
  let timer: number | undefined
  let generation = 0

  function idle() {
    window.clearTimeout(timer)
    copy.innerHTML = iconSvg('copy', 14)
    delete copy.dataset.copied
  }

  async function onCopy(event: MouseEvent) {
    event.stopPropagation()
    if (!copy.isConnected) return
    const ticket = ++generation
    idle()
    const ok = await copyText(getText())
    if (!ok || ticket !== generation || !copy.isConnected) return
    copy.innerHTML = iconSvg('check', 14)
    copy.dataset.copied = 'true'
    timer = window.setTimeout(idle, 1200)
  }

  copy.addEventListener('click', onCopy)
  idle()
  return {
    bar,
    resume() {
      if (wrap) syncWrap(wrap)
    },
    pause() {
      generation++
      if (copy.dataset.copied) idle()
    },
    destroy() {
      generation++
      window.clearTimeout(timer)
      wrap?.removeEventListener('click', toggleWrap)
      copy.removeEventListener('click', onCopy)
    },
  }
}
