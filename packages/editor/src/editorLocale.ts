import type { EditorChrome } from './editorChrome.ts'
import type { FileController } from './fileController.ts'
import { applyLanguage, getLocale, t } from './i18n.ts'
import { relabelLightbox } from './lightbox.ts'
import type { createOutline } from './outline.ts'
import { getSettings, notify } from './settings.ts'
import { reopenSettingsModal } from './settingsModal.ts'
import type { Sidebar } from './sidebar.ts'

interface LocaleHost {
  chrome: Pick<EditorChrome, 'relabel' | 'elements'>
  files: Pick<FileController, 'renderEmptyState'>
  sidebar: Pick<Sidebar, 'isOpen' | 'el'>
  outline: Pick<ReturnType<typeof createOutline>, 'renderOutline'>
  relabelWindowControls(): void
}

/** 语言变化只更新常驻控件。加载提示不能被空态覆盖，当前文档和灯箱保持原位。 */
export function bindEditorLocale({ chrome, files, sidebar, outline, relabelWindowControls }: LocaleHost) {
  function refresh() {
    if (document.querySelector('.settings-card')) reopenSettingsModal()
    chrome.relabel()
    relabelWindowControls()
    relabelLightbox()
    sidebar.el.setAttribute('aria-label', t('outlineTitle'))
    const classes = document.documentElement.classList
    if (classes.contains('is-loading')) {
      chrome.elements.contentEl.querySelector('.loading-spinner')?.setAttribute('aria-label', t('loading'))
    } else if (classes.contains('is-empty')) files.renderEmptyState()
    else if (sidebar.isOpen()) outline.renderOutline()
  }

  // 首帧可由壳注入语言。异步设置明确指定了另一种语言时才需要校正。
  let applied = getSettings().language
  if (applied !== 'system' && applied !== getLocale()) {
    applyLanguage(applied)
    refresh()
  }
  return notify(({ language }) => {
    if (language === applied) return
    applied = language
    applyLanguage(language)
    refresh()
  })
}
