import { appDirs, appVersion, openWithDefault } from '@lector/shell-web'
import { showToast } from './feedback.ts'
import { t } from './i18n.ts'
import { groupLabel, h, row } from './settingsRows.ts'
import { shortcutGroups } from './shortcutsPanel.ts'

export function buildShortcuts(shortcuts: HTMLElement) {
  const shortcutGrid = h('div', 'settings-shortcut-grid')
  for (const group of shortcutGroups()) {
    const groupCard = h('section', 'settings-shortcut-card')
    const title = h('h3', 'settings-row-label settings-shortcut-title')
    title.textContent = group.title
    groupCard.appendChild(title)
    for (const r of group.rows) {
      const line = h('div', 'settings-row settings-shortcut-row')
      const label = h('span', 'settings-shortcut-label')
      label.textContent = r.label
      const keys = h('kbd', 'shortcut-keys')
      keys.textContent = r.keys
      line.append(label, keys)
      groupCard.appendChild(line)
    }
    shortcutGrid.appendChild(groupCard)
  }
  shortcuts.appendChild(shortcutGrid)
}

export function buildAbout(about: HTMLElement, signal: AbortSignal) {
  const pane = h('div', 'about-pane')
  const hero = h('div', 'about-hero')
  const aboutLogo = h('img', 'about-logo')
  aboutLogo.src = '/lector-mark.svg'
  aboutLogo.alt = ''
  const aboutName = h('div', 'about-name')
  const nameEl = h('div', 'about-title')
  nameEl.textContent = 'Lector'
  const taglineEl = h('div', 'about-tagline')
  taglineEl.textContent = t('emptyTagline')
  aboutName.append(nameEl, taglineEl)
  hero.append(aboutLogo, aboutName)
  pane.appendChild(hero)
  const versionValue = h('span', 'row-static')
  versionValue.textContent = '…'
  void appVersion().catch(() => null).then((v) => {
    if (v && !signal.aborted) versionValue.textContent = `v${v}`
  })
  // 仍用 row()：它留着 .settings-row 这条搜索锚点，搜「版本」能找到这一节。
  const versionRow = row(t('versionLabel'), versionValue)
  versionRow.classList.add('about-version')
  pane.appendChild(versionRow)
  about.appendChild(pane)

  // 维护：「我的数据存在哪」的自问自答处。便携版用户尤其需要看见数据是否在程序旁，
  // 以及随时能打开这两个目录。只有两行，单占一个导航项太碎，挂在名片下面。
  // 壳侧解析路径，Web 只拿到这两条并交给 open_with_default 打开——不开通用路径能力。
  const dirs = appDirs().catch(() => null)
  function openDirRow(label: string, key: 'data' | 'logs'): HTMLElement {
    const btn = h('button', 'btn btn-ghost')
    btn.type = 'button'
    btn.textContent = t('openFolderAction')
    btn.disabled = true
    const hint = h('span', 'row-hint row-path')
    void dirs.then(paths => {
      const path = paths?.[key]
      if (signal.aborted || !path) return
      hint.textContent = path
      btn.disabled = false
      btn.addEventListener('click', () => {
        void openWithDefault(path).catch(() => {
          if (!signal.aborted) showToast(t('openFailed'))
        })
      }, { signal })
    })
    const r = row(label, btn)
    r.classList.add('has-hint')
    r.querySelector('.row-text')?.appendChild(hint)
    return r
  }
  about.append(groupLabel(t('maintenance')), openDirRow(t('openDataDir'), 'data'), openDirRow(t('openLogDir'), 'logs'))
}
