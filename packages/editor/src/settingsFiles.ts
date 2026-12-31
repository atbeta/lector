import { pickAppPath } from '@lector/shell-web'
import { appInfoFor, resolvedAppName } from './appInfo.ts'
import { showToast } from './feedback.ts'
import { t } from './i18n.ts'
import { iconSvg } from './icons.ts'
import type { SettingsForm } from './settingsForm.ts'
import { groupLabel, h, row, textField, toggleRow } from './settingsRows.ts'

/** number[]（IPC 序列化的 PNG 字节）→ data URL，直接喂 <img>。 */
function pngDataUrl(bytes: number[]): string {
  let bin = ''
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode(...bytes.slice(i, i + 0x8000))
  }
  return `data:image/png;base64,${btoa(bin)}`
}

export function buildFiles(files: HTMLElement, form: SettingsForm) {
  const { signal } = form
  files.append(
    groupLabel(t('settingsGroupFileSafety')),
    toggleRow(form, 'closeAlwaysConfirmsChanges', t('confirmClose')),
    toggleRow(form, 'recoverUnsaved', t('recoverUnsaved'), t('recoverUnsavedHint')),
    groupLabel(t('settingsGroupOpenWith')),
  )
  const appListEl = h('div', 'app-list')

  function appItem(path: string | null, current: string): HTMLElement {
    const item = h('div', 'app-item')
    item.tabIndex = 0
    item.setAttribute('role', 'button')
    item.dataset.active = String((path ?? '') === current)

    const iconBox = h('span', 'app-item-icon')
    iconBox.innerHTML = iconSvg(path ? 'appWindow' : 'fileOutput')
    const text = h('span', 'app-item-text')
    const name = h('span', 'app-item-name')
    name.textContent = path ? resolvedAppName(path) : t('externalAppSystemDefault')
    text.appendChild(name)
    // 两行制：应用行是「名称 + 路径」，系统默认行也给一行说明——
    // 行高一致，列表读起来才是清单而不是参差的几行字。
    const sub = h('span', 'app-item-path')
    sub.textContent = path ?? t('externalAppSystemDefaultHint')
    text.appendChild(sub)
    const check = h('span', 'app-item-check')
    check.innerHTML = iconSvg('check', 14)
    item.append(iconBox, text, check)

    if (path) {
      const remove = h('button', 'app-item-remove')
      remove.type = 'button'
      remove.innerHTML = iconSvg('close', 13)
      remove.setAttribute('aria-label', t('externalAppRemove'))
      remove.title = t('externalAppRemove')
      remove.addEventListener('click', (e) => {
        e.stopPropagation()
        if (item.isConnected) form.removeApp(path)
      })
      item.appendChild(remove)

      // 图标与真名是装饰性的，异步到了再换上；节点可能已被重渲染丢弃，无所谓。
      void appInfoFor(path).then((info) => {
        if (signal.aborted || !item.isConnected || !info) return
        if (info.name) name.textContent = info.name
        if (info.icon_png && info.icon_png.length > 0) {
          const img = document.createElement('img')
          img.src = pngDataUrl(info.icon_png)
          img.alt = ''
          iconBox.replaceChildren(img)
        }
      })
    }

    const onPick = () => { if (item.isConnected) form.selectApp(path ?? '') }
    item.addEventListener('click', onPick)
    item.addEventListener('keydown', (e) => {
      if (e.target === item && (e.key === 'Enter' || e.key === ' ')) {
        e.preventDefault()
        onPick()
      }
    })
    return item
  }

  // 无关的设置变化不替换列表节点，保留当前键盘焦点。
  let previous = ''
  form.watch(s => {
    const current = s.externalApp
    const key = JSON.stringify([current, s.externalAppRecent])
    if (previous === key) return
    previous = key
    const paths = [...s.externalAppRecent]
    if (current && !paths.includes(current)) paths.unshift(current)
    appListEl.replaceChildren(appItem(null, current), ...paths.map(path => appItem(path, current)))
  })

  const listRow = row(t('externalAppList'), appListEl, t('externalAppListHint'))
  listRow.classList.add('settings-row-stack')
  files.appendChild(listRow)

  // 添加：「浏览…」是主路径（手打可执行文件路径在 Windows 上太难：长、带空格、
  // per-user / per-machine 两套位置）；输入框留给粘贴与 PATH 上的命令名。
  // 常用应用列表由**用户自己的选择**长出来，而不是硬编码一份猜的路径表。
  const addInput = h('input', 'settings-input')
  addInput.type = 'text'
  addInput.spellcheck = false
  addInput.placeholder = 'C:\\Program Files\\Typora\\Typora.exe'
  const addBrowseBtn = h('button', 'btn btn-ghost')
  addBrowseBtn.type = 'button'
  addBrowseBtn.textContent = t('externalAppBrowse')
  const addRow = h('div', 'settings-inline')
  addRow.append(addInput, addBrowseBtn)

  function commitAdd() {
    form.addApp(addInput.value)
    addInput.value = ''
  }
  addInput.addEventListener('keydown', event => {
    if (event.key !== 'Enter' || event.isComposing) return
    event.preventDefault()
    commitAdd()
  }, { signal })
  addInput.addEventListener('blur', commitAdd, { signal })
  addBrowseBtn.addEventListener('click', () => {
    void form.browse(pickAppPath).catch(() => {
      if (!signal.aborted) showToast(t('openFailed'))
    })
  }, { signal })
  const addAppRow = row(t('externalAppAdd'), addRow, t('externalAppAddHint'))
  addAppRow.classList.add('settings-row-stack')
  files.append(addAppRow, row(t('externalAppArgs'), textField(form, 'externalAppArgs')))
}
