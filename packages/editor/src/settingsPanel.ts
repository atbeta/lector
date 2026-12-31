import { prepareDialog } from './dialog.ts'
import { t } from './i18n.ts'
import { iconSvg } from './icons.ts'
import { buildFiles } from './settingsFiles.ts'
import type { SettingsForm } from './settingsForm.ts'
import { buildImages } from './settingsImages.ts'
import { buildAppearance, buildEditing, buildMarkdown, buildReading } from './settingsPreferences.ts'
import { buildAbout, buildShortcuts } from './settingsReference.ts'
import { h } from './settingsRows.ts'

/** 一节的标题（分区内容的第一行）。 */
function sectionTitle(label: string): HTMLElement {
  const el = h('h3', 'settings-group-title')
  el.textContent = label
  return el
}

/** 分区只建一次。搜索和导航共用同一个过滤函数，不替换输入或拖动中的控件。 */
export function buildSettingsPanel(form: SettingsForm, initialSection: string, close: () => void) {
  let sectionId = initialSection
  const { signal } = form
  const backdrop = h('div', 'modal-backdrop')
  const card = h('div', 'modal-card settings-card')

  // ── 头部：标题 + 搜索 + 关闭 ──
  const header = h('div', 'modal-header settings-header')
  const title = h('h2', 'modal-title')
  title.textContent = t('settingsTitle')
  prepareDialog(card, title)

  const search = h('input', 'settings-search')
  search.type = 'search'
  search.placeholder = t('settingsSearch')
  search.setAttribute('aria-label', t('settingsSearch'))
  // 放大镜挂在胶囊输入框里（装饰，不抢焦点）
  const searchWrap = h('div', 'settings-search-wrap')
  const searchIcon = h('span', 'settings-search-icon')
  searchIcon.innerHTML = iconSvg('search', 14)
  searchWrap.append(searchIcon, search)

  const closeBtn = h('button', 'btn-icon')
  closeBtn.innerHTML = iconSvg('close')
  closeBtn.setAttribute('aria-label', t('close'))
  closeBtn.addEventListener('click', close, { signal })
  header.append(title, searchWrap, closeBtn)
  card.appendChild(header)

  const panes = h('div', 'settings-panes')
  const nav = h('nav', 'settings-nav')
  const content = h('div', 'settings-content')
  panes.append(nav, content)
  card.appendChild(panes)

  // ── 各分区内容 ──
  // 建一次、常驻在 DOM 里，切换分区只改 hidden：重建会让滑块拖拽中断
  // （指针捕获跑在被删掉的 DOM 上），也会让滚动位置丢失。
  const panesBySection = new Map<string, HTMLElement>()
  const navButtons = new Map<string, HTMLButtonElement>()

  const makeSection = (id: string, label: string, icon: string): HTMLElement => {
    const el = h('section', 'settings-group')
    el.dataset.section = id
    el.appendChild(sectionTitle(label))
    content.appendChild(el)
    panesBySection.set(id, el)

    const btn = h('button', 'settings-nav-item')
    btn.type = 'button'
    btn.dataset.section = id
    const iconEl = h('span', 'settings-nav-icon')
    iconEl.innerHTML = iconSvg(icon, 16)
    const text = h('span', 'settings-nav-label')
    text.textContent = label
    btn.append(iconEl, text)
    btn.addEventListener('click', () => showSection(id), { signal })
    nav.appendChild(btn)
    navButtons.set(id, btn)
    return el
  }

  function showSection(id: string): void {
    sectionId = id
    search.value = ''
    applyFilter()
    content.scrollTop = 0
  }

  const reading = makeSection('reading', t('reading'), 'book')
  const appearance = makeSection('appearance', t('appearance'), 'palette')
  const editing = makeSection('editing', t('editing'), 'pencil')
  const markdown = makeSection('markdown', t('markdown'), 'hash')
  const images = makeSection('images', t('images'), 'image')
  const files = makeSection('files', t('files'), 'folder')
  const shortcuts = makeSection('shortcuts', t('shortcutTitle'), 'keyboard')
  const about = makeSection('about', t('about'), 'info')
  navButtons.get('shortcuts')?.classList.add('settings-nav-reference')

  buildReading(reading, form)
  buildAppearance(appearance, form)
  buildEditing(editing, form)
  buildMarkdown(markdown, form)
  buildImages(images, form)
  buildFiles(files, form)
  buildShortcuts(shortcuts)
  buildAbout(about, signal)

  // 每个组标题与其后的设置行收进一张分组卡片：组的边界由卡片给出，
  // 而不是靠一行小灰字和满屏的通栏分隔线去猜。建完再统一收，
  // 各分区的拼装代码就不用关心自己落在哪张卡里。
  for (const section of panesBySection.values()) {
    let block: HTMLElement | null = null
    for (const child of [...section.children] as HTMLElement[]) {
      if (child.classList.contains('settings-row-label')) {
        block = h('div', 'settings-block')
        child.after(block)
      } else if (block && child.classList.contains('settings-row')) {
        block.appendChild(child)
      } else {
        block = null
      }
    }
  }

  // ── 底栏 ──
  // 「恢复默认」靠左、「关闭」靠右：不可逆的动作不和主操作挤在一起，免得顺手点错。
  const footer = h('div', 'modal-footer settings-footer')
  const reset = h('button', 'btn')
  reset.textContent = t('resetDefaults')
  reset.addEventListener('click', () => {
    // 危险动作：清主题/排版/自定义样式都不可逆
    if (window.confirm(t('resetConfirm'))) form.reset()
  }, { signal })
  const done = h('button', 'btn btn-primary')
  done.textContent = t('done')
  done.addEventListener('click', close, { signal })
  footer.append(reset, done)
  card.appendChild(footer)

  /**
   * 行的显隐只有一个出口：搜索和「看哪个分区」都走这里，谁也不会盖掉谁。
   *
   * 空搜索 = 常规浏览：只看上次的分区。
   * 有搜索 = 跨分区找：不问分区，文案命中的行一律翻出来。
   * （不再有「按图片档位过滤」这一层：档位过滤会让用户搜不到自己看不见的设置，
   *  而图片那两根轴的可用性现在由禁用态表达——值始终在，只是暂时改不了。）
   *
   * 不重建 DOM、只翻 hidden：拖到一半的滑块不会被搜索打断。
   */
  function applyFilter(): void {
    const q = search.value.trim().toLowerCase()
    const browsing = !q
    let visibleTotal = 0
    for (const [id, el] of panesBySection) {
      navButtons.get(id)?.classList.toggle('active', browsing && id === sectionId)
      if (browsing && id !== sectionId) {
        el.hidden = true
        continue
      }
      let visibleInSection = 0
      for (const r of el.querySelectorAll<HTMLElement>('.settings-row')) {
        const hit = browsing || (r.textContent ?? '').toLowerCase().includes(q)
        r.hidden = !hit
        if (hit) visibleInSection++
      }
      for (const block of el.querySelectorAll<HTMLElement>('.settings-block')) {
        block.hidden = ![...block.querySelectorAll<HTMLElement>('.settings-row')].some((r) => !r.hidden)
      }
      for (const card of el.querySelectorAll<HTMLElement>('.settings-shortcut-card')) {
        card.hidden = !browsing && ![...card.querySelectorAll<HTMLElement>('.settings-row')].some((r) => !r.hidden)
      }
      el.hidden = visibleInSection === 0
      // 搜索时收起组内小标题（与分区标题同一取舍）；浏览时按分区显隐。
      for (const sub of el.querySelectorAll<HTMLElement>('.settings-row-label')) sub.hidden = !browsing
      // 常规浏览时左侧选中项已经说明当前分区；搜索跨分区时才显示标题说明命中归属。
      el.querySelector<HTMLElement>('.settings-group-title')!.hidden = browsing || visibleInSection === 0
      visibleTotal += visibleInSection
    }
    empty.hidden = visibleTotal > 0
  }

  const empty = h('div', 'settings-empty')
  empty.textContent = t('settingsNoResult')
  empty.hidden = true
  content.appendChild(empty)

  search.addEventListener('input', applyFilter, { signal })
  backdrop.appendChild(card)
  backdrop.addEventListener('click', event => {
    if (event.target === backdrop) close()
  }, { signal })
  showSection(initialSection)
  return { backdrop, search, section: () => sectionId, card, initialFocus: navButtons.get(sectionId) }
}
