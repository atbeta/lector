import { iconSvg } from './icons.ts'
import { t } from './i18n.ts'
import { buildOutlineTree, type OutlineHeading, type OutlineNode } from './outlineModel.ts'
import { outlineKey } from './outlinePreferences.ts'

export interface OutlineRow {
  key: string
  button: HTMLButtonElement
  parent: OutlineRow | undefined
}

interface TreeActions {
  isCollapsed(key: string): boolean
  toggle(key: string): void
  jump(id: string): void
}

export function showOutlineMessage(body: HTMLElement, message: string): void {
  const p = document.createElement('p')
  p.className = 'outline-empty'
  p.textContent = message
  body.replaceChildren(p)
}

export function renderOutlineTree(body: HTMLElement, headings: readonly OutlineHeading[], actions: TreeActions) {
  const rows = new Map<string, OutlineRow>()
  const groups = new Map<string, { node: HTMLElement; twisty: HTMLButtonElement }[]>()
  const list = document.createElement('div')
  list.className = 'outline-list'

  // 手动折叠与自动展开共用同一出口，就地更新同名分支，不打断键盘焦点。
  function syncCollapsed(key: string): void {
    const collapsed = actions.isCollapsed(key)
    for (const { node, twisty } of groups.get(key) ?? []) {
      node.dataset.collapsed = String(collapsed)
      twisty.setAttribute('aria-expanded', String(!collapsed))
      twisty.setAttribute('aria-label', collapsed ? t('outlineExpand') : t('outlineCollapse'))
    }
  }

  function build(nodes: readonly OutlineNode[], host: HTMLElement, parent?: OutlineRow): void {
    for (const heading of nodes) {
      const key = outlineKey(heading)
      const node = document.createElement('div')
      node.className = 'outline-node'
      const line = document.createElement('div')
      line.className = 'outline-line'
      const twisty = document.createElement('button')
      twisty.type = 'button'
      twisty.className = 'outline-twisty'
      if (heading.children.length) {
        twisty.dataset.outlineKey = key
        twisty.innerHTML = iconSvg('chevronDown', 14)
        const group = groups.get(key) ?? []
        group.push({ node, twisty })
        groups.set(key, group)
      } else {
        // 叶子也占一列，让同级文字对齐。
        node.dataset.collapsed = 'false'
        twisty.classList.add('outline-twisty-empty')
        twisty.tabIndex = -1
        twisty.setAttribute('aria-hidden', 'true')
      }

      const button = document.createElement('button')
      button.type = 'button'
      button.className = 'outline-row'
      button.dataset.depth = String(heading.depth)
      button.dataset.blockId = heading.id
      // 独立的 flex 子项才能让长标题显示省略号。
      const text = document.createElement('span')
      text.className = 'outline-text'
      text.textContent = heading.text
      button.append(text)
      line.append(twisty, button)
      node.append(line)
      host.append(node)
      const row = { key, button, parent }
      rows.set(heading.id, row)
      if (heading.children.length) {
        const kids = document.createElement('div')
        kids.className = 'outline-kids'
        node.append(kids)
        build(heading.children, kids, row)
      }
    }
  }

  function onClick(event: MouseEvent): void {
    if (!(event.target instanceof Element)) return
    const button = event.target.closest('button')
    if (!button) return
    if (button.dataset.blockId) actions.jump(button.dataset.blockId)
    else if (button.dataset.outlineKey) {
      event.stopPropagation()
      actions.toggle(button.dataset.outlineKey)
    }
  }

  build(buildOutlineTree(headings), list)
  for (const key of groups.keys()) syncCollapsed(key)
  list.addEventListener('click', onClick)
  body.replaceChildren(list)
  return { rows, syncCollapsed, dispose: () => list.removeEventListener('click', onClick) }
}
