// 表格网格编辑弹窗：点表格预览打开，改完一次写回 GFM 源码。
// 移植自 notefast 的 TableEditorDialog（React）为无依赖的 DOM 实现。
//
// 为什么不进聚焦块的 CodeMirror：管道表格在纯文本里改列/删行极其痛苦，
// 而表格恰好是「结构上想网格、存储上要源码」的典型——弹窗管网格，写回管源码。

import { t } from './i18n.ts'
import { prepareDialog, trapDialogFocus } from './dialog.ts'
import { mod } from './keys.ts'
import { hideContextMenu, isContextMenuOpenFor, showContextMenu, type ContextMenuItem } from './contextMenu.ts'
import { iconSvg } from './icons.ts'
import { isNumericCell } from './markdownBlocks.ts'
import {
  addCol,
  addRow,
  cellEditorText,
  deleteCol,
  deleteRow,
  moveCol,
  moveRow,
  padTable,
  parseTable,
  serializeTableEdit,
  setCell,
  setColumnAlign,
  type ParsedTable,
  type TableAlign,
} from './tableModel.ts'

type Axis = 'row' | 'col'

export interface TablePosition {
  row: number
  col: number
}

/** 直接取预览表格的行列序号，命中链接、粗体等内层节点也能定位。 */
export function tablePositionAt(target: EventTarget | null): TablePosition | undefined {
  if (!(target instanceof Element)) return
  const cell = target.closest<HTMLTableCellElement>('.table-wrap td, .table-wrap th')
  const tr = cell?.parentElement
  if (!cell || !(tr instanceof HTMLTableRowElement)) return
  return { row: cell.tagName === 'TH' ? -1 : tr.sectionRowIndex, col: cell.cellIndex }
}

// 由普通输入框菜单追加表格操作，保留剪切、复制、粘贴等原有入口。
const cellMenus = new WeakMap<HTMLElement, () => ContextMenuItem[]>()

export function tableCellMenuItems(field: HTMLElement): ContextMenuItem[] {
  return cellMenus.get(field)?.() ?? []
}

export function openTableEditor(opts: {
  /** 表格块的原文（GFM 管道表格）。 */
  source: string
  initialCell?: TablePosition | undefined
  /** 完成（含「编辑源码」）：把网格序列化回 Markdown；取消 / 遮罩 / Esc 丢弃草稿。 */
  onDone: (markdown: string) => void
  /** 「编辑源码」：同样先写回网格结果，再由调用方把块切到源码编辑。 */
  onEditSource: (markdown: string) => void
}): void {
  const initial = padTable(parseTable(opts.source.replace(/\n$/, '').split('\n')))
  let draft = initial
  let closed = false

  const backdrop = document.createElement('div')
  backdrop.className = 'modal-backdrop'
  const card = document.createElement('div')
  card.className = 'modal-card table-editor-card'
  let releaseFocus: () => void = () => {}

  const header = document.createElement('div')
  header.className = 'modal-header'
  const title = document.createElement('h2')
  title.className = 'modal-title'
  title.textContent = t('tableTitle')
  prepareDialog(card, title)
  const cancelBtn = document.createElement('button')
  cancelBtn.type = 'button'
  cancelBtn.className = 'btn btn-ghost'
  cancelBtn.textContent = t('cancel')
  const sourceBtn = document.createElement('button')
  sourceBtn.type = 'button'
  // 次要动作统一 ghost（与 dialog.ts 的确认/取消同一套语言）
  sourceBtn.className = 'btn btn-ghost'
  sourceBtn.textContent = t('tableEditSource')
  const doneBtn = document.createElement('button')
  doneBtn.type = 'button'
  doneBtn.className = 'btn btn-primary'
  doneBtn.textContent = t('tableDone')
  header.append(title, cancelBtn, sourceBtn, doneBtn)

  const bodyEl = document.createElement('div')
  bodyEl.className = 'table-editor-body'

  const hint = document.createElement('div')
  hint.className = 'table-editor-hint'
  hint.textContent = t('tableKeyHint', { key: mod('Enter') })
  card.append(header, bodyEl, hint)
  bodyEl.addEventListener('scroll', hideContextMenu)
  let lastCell: HTMLTextAreaElement | null = null
  const columns: HTMLTextAreaElement[][] = []
  backdrop.appendChild(card)

  // 调整窗口宽度会让文字重新折行。批量读写高度，避免每格触发一次布局。
  function fitCells(cells: HTMLTextAreaElement[]): void {
    for (const cell of cells) cell.style.height = '0px'
    const heights = cells.map((cell) => Math.max(cell.scrollHeight + 2, 36))
    cells.forEach((cell, i) => { cell.style.height = `${heights[i]}px` })
  }

  let gridWidth = 0
  let resizeFrame = 0
  const observer = new ResizeObserver(() => {
    if (gridWidth === bodyEl.clientWidth) {
      updateStickyHeader()
      return
    }
    cancelAnimationFrame(resizeFrame)
    resizeFrame = requestAnimationFrame(fitGrid)
  })
  function fitGrid(): void {
    gridWidth = bodyEl.clientWidth
    fitCells([...bodyEl.querySelectorAll('textarea')])
    updateStickyHeader()
  }

  // 多行表头可能高过弹窗。至少给正文留出一行空间，否则允许表头随内容滚走。
  function updateStickyHeader(): void {
    const head = bodyEl.querySelector('thead')
    if (!head) return
    const height = head.offsetHeight
    const sticky = height + 64 <= bodyEl.clientHeight
    head.classList.toggle('sticky', sticky)
    bodyEl.style.setProperty('--table-header-height', sticky ? `${height + 12}px` : '6px')
  }

  function finish(commit: boolean, editSource = false): void {
    if (closed) return
    closed = true
    document.removeEventListener('keydown', onKey, true)
    observer.disconnect()
    cancelAnimationFrame(resizeFrame)
    hideContextMenu()
    backdrop.remove()
    releaseFocus()
    if (!commit) return
    const md = serializeTableEdit(opts.source, initial, draft)
    if (editSource) opts.onEditSource(md)
    else if (md !== opts.source) opts.onDone(md)
  }

  function onKey(e: KeyboardEvent): void {
    // 编辑器里 Esc 是「取消聚焦」；弹窗开着时它只属于弹窗（capture 拦截）
    if (e.isComposing) return
    if ((e.key === 'Escape' || e.key === 'Tab') && document.querySelector('.context-menu')) {
      e.preventDefault()
      e.stopImmediatePropagation()
      hideContextMenu()
      lastCell?.focus({ preventScroll: true })
      return
    }
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      finish(false)
    }
  }

  /** 单元格：textarea 自适应高度；Enter 跳下一行（末行自动补行）。 */
  function makeCell(row: number, col: number, value: string): HTMLTextAreaElement {
    const ta = document.createElement('textarea')
    ta.rows = 1
    ta.value = cellEditorText(value)
    const originalText = ta.value
    ta.addEventListener('focus', () => { lastCell = ta })
    cellMenus.set(ta, () => [
      ...axisItems('col', row, col, true),
      ...axisItems('row', row, col, true),
    ])
    ta.dataset.row = String(row)
    ta.dataset.col = String(col)
    columns[col]!.push(ta)
    ta.spellcheck = false
    ta.setAttribute(
      'aria-label',
      row < 0 ? t('tableHeaderCell', { n: col + 1 }) : t('tableBodyCell', { row: row + 1, col: col + 1 }),
    )
    ta.addEventListener('input', () => {
      draft = setCell(draft, row, col, ta.value === originalText ? value : ta.value)
      if (row >= 0 && draft.aligns[col] === 'none') {
        ta.style.textAlign = isNumericCell(ta.value.trim()) ? 'right' : 'left'
        alignHeader(col)
      }
      fitCells([ta])
      if (row < 0) updateStickyHeader()
    })
    ta.addEventListener('keydown', (e) => {
      if (e.isComposing) return
      if (e.key === 'Enter') {
        // Shift + Enter 走原生换行，保留选区替换、输入法和框内撤销。
        if (e.shiftKey) return
        e.preventDefault()
        if (e.metaKey || e.ctrlKey || row + 1 >= draft.body.length) {
          changeGrid(addRow(draft, row + 1), row + 1, col)
        } else {
          focusCell(row + 1, col)
        }
        return
      }
      if (e.key === 'Tab') {
        // 单元格之间略过结构按钮，首尾仍可用 Tab 走到弹窗按钮。
        const cols = draft.header.length
        const next = (row + 1) * cols + col + (e.shiftKey ? -1 : 1)
        if (next >= 0 && next < (draft.body.length + 1) * cols) {
          e.preventDefault()
          focusCell(Math.floor(next / cols) - 1, next % cols)
        }
        return
      }
      if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
        e.preventDefault()
        move('row', row, col, e.key === 'ArrowUp' ? -1 : 1)
      }
    })
    return ta
  }

  function focusCell(row: number, col: number): void {
    const cell = columns[col]?.[row + 1]
    cell?.focus({ preventScroll: true })
    cell?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }

  // 与阅读档一致：自动模式按格判断数字，整列非空值都是数字时表头也靠右。
  function alignHeader(col: number): void {
    const align = draft.aligns[col]!
    const header = columns[col]![0]!
    if (align !== 'none') {
      header.style.textAlign = align
      return
    }
    let numeric = false
    for (const row of draft.body) {
      const text = row[col]!.trim()
      if (!text) continue
      numeric = isNumericCell(text)
      if (!numeric) break
    }
    header.style.textAlign = numeric ? 'right' : 'left'
  }

  function alignColumn(col: number): void {
    const align = draft.aligns[col]!
    const cells = columns[col]!
    for (let i = 1; i < cells.length; i++) {
      const cell = cells[i]!
      cell.style.textAlign = align === 'none' ? (isNumericCell(cell.value.trim()) ? 'right' : 'left') : align
    }
    alignHeader(col)
  }

  function alignmentMenu(row: number, col: number): ContextMenuItem {
    const choose = (align: TableAlign) => {
      draft = setColumnAlign(draft, col, align)
      // 只更新本列样式，保留输入框、选区与原生撤销栈。
      alignColumn(col)
      // 从固定表头操作时，原先编辑的行可能已滚出视口，避免把用户拉回旧位置。
      const cells = columns[col]!
      const target = cells[row + 1]!
      const rect = target.getBoundingClientRect()
      const visible = rect.top >= cells[0]!.getBoundingClientRect().bottom &&
        rect.bottom <= bodyEl.getBoundingClientRect().bottom
      const focusTarget = visible ? target : cells[0]!
      focusTarget.focus({ preventScroll: true })
    }
    const current = draft.aligns[col]
    return {
      label: t('tableAlign'),
      separatorBefore: true,
      choices: [
        { label: t('tableAlignAuto'), checked: current === 'none', run: () => choose('none') },
        { label: t('tableAlignLeft'), icon: 'alignLeft', checked: current === 'left', run: () => choose('left') },
        { label: t('tableAlignCenter'), icon: 'alignCenter', checked: current === 'center', run: () => choose('center') },
        { label: t('tableAlignRight'), icon: 'alignRight', checked: current === 'right', run: () => choose('right') },
      ],
    }
  }

  function changeGrid(next: ParsedTable, row: number, col: number): void {
    draft = next
    renderGrid()
    focusCell(Math.min(row, draft.body.length - 1), Math.min(col, draft.header.length - 1))
  }

  function move(axis: Axis, row: number, col: number, step: number): void {
    const isRow = axis === 'row'
    const from = isRow ? row : col
    const to = from + step
    if (from < 0 || to < 0 || to >= (isRow ? draft.body.length : draft.header.length)) return
    if (isRow) changeGrid(moveRow(draft, row, to), to, col)
    else changeGrid(moveCol(draft, col, to), row, to)
  }

  function axisItems(axis: Axis, row: number, col: number, separatorBefore = false): ContextMenuItem[] {
    const isRow = axis === 'row'
    const index = isRow ? row : col
    const count = isRow ? draft.body.length : draft.header.length
    const insert = (offset: number) => {
      if (isRow) changeGrid(addRow(draft, row + offset), row + offset, col)
      else changeGrid(addCol(draft, col + offset), row, col + offset)
    }
    // 表头只允许向下插入行。
    if (isRow && row < 0) return [{ separatorBefore, label: t('tableInsertBelow'), run: () => insert(1) }]
    return [
      { separatorBefore, label: t(isRow ? 'tableInsertAbove' : 'tableInsertLeft'), run: () => insert(0) },
      { label: t(isRow ? 'tableInsertBelow' : 'tableInsertRight'), run: () => insert(1) },
      ...(isRow ? [] : [alignmentMenu(row, col)]),
      {
        separatorBefore: true,
        label: t(isRow ? 'tableMoveUp' : 'tableMoveLeft'),
        disabled: index === 0,
        run: () => move(axis, row, col, -1),
      },
      {
        label: t(isRow ? 'tableMoveDown' : 'tableMoveRight'),
        disabled: index === count - 1,
        run: () => move(axis, row, col, 1),
      },
      {
        separatorBefore: true,
        label: t(isRow ? 'tableDelRow' : 'tableDelCol'),
        danger: true,
        disabled: !isRow && draft.header.length === 1,
        run: () => changeGrid(isRow ? deleteRow(draft, row) : deleteCol(draft, col), row, col),
      },
    ]
  }

  /** 行列共用一个菜单入口，移动时保留另一个方向的焦点位置。 */
  function axisMenu(axis: Axis, index: number): HTMLButtonElement {
    const isRow = axis === 'row'
    const label = t(isRow ? 'tableRowActions' : 'tableColActions', { n: index + 1 })
    const menu = document.createElement('button')
    menu.type = 'button'
    menu.className = 'table-editor-op'
    menu.dataset.axis = axis
    menu.title = label
    menu.setAttribute('aria-label', label)
    menu.setAttribute('aria-haspopup', 'menu')
    menu.setAttribute('aria-expanded', 'false')
    menu.innerHTML = iconSvg('moreHorizontal', 16)
    menu.addEventListener('click', () => {
      if (isContextMenuOpenFor(menu)) return hideContextMenu()
      const row = isRow ? index : Number(lastCell?.dataset.row ?? -1)
      const col = isRow ? Number(lastCell?.dataset.col ?? 0) : index
      const rect = menu.getBoundingClientRect()
      showContextMenu(axisItems(axis, row, col), rect.left, rect.bottom + 4, menu)
    })
    return menu
  }

  /** 结构变化（增删行列）后整网重绘；单元格输入不走这里。 */
  function renderGrid(): void {
    const cols = draft.header.length
    columns.length = 0
    // 按列数自适应弹窗宽度（≤4 列保持 960px，宽表在大屏上自动舒展，见 overlays.css）。
    card.style.setProperty('--table-cols', String(cols))
    bodyEl.replaceChildren()
    const grid = document.createElement('table')
    grid.className = 'table-editor-grid'

    const thead = document.createElement('thead')
    const hr = document.createElement('tr')
    const controls = document.createElement('tr')
    controls.appendChild(document.createElement('th'))
    const headGutter = document.createElement('th')
    headGutter.className = 'table-editor-reorder-gutter'
    hr.appendChild(headGutter)
    draft.header.forEach((cell, ci) => {
      columns.push([])
      const actions = document.createElement('th')
      actions.appendChild(axisMenu('col', ci))
      controls.appendChild(actions)
      const th = document.createElement('th')
      th.appendChild(makeCell(-1, ci, cell))
      hr.appendChild(th)
    })
    const addColTh = document.createElement('th')
    addColTh.className = 'table-editor-gutter'
    const addColBtn = document.createElement('button')
    addColBtn.type = 'button'
    addColBtn.className = 'table-editor-add-col'
    addColBtn.title = t('tableAddCol')
    addColBtn.setAttribute('aria-label', t('tableAddCol'))
    addColBtn.innerHTML = iconSvg('plus', 16)
    addColBtn.addEventListener('click', () => changeGrid(addCol(draft), -1, cols))
    addColTh.appendChild(addColBtn)
    hr.appendChild(addColTh)
    controls.appendChild(document.createElement('th'))
    thead.append(controls, hr)

    const tbody = document.createElement('tbody')
    draft.body.forEach((row, ri) => {
      const tr = document.createElement('tr')
      const reorder = document.createElement('td')
      reorder.className = 'table-editor-reorder-gutter'
      reorder.appendChild(axisMenu('row', ri))
      tr.appendChild(reorder)
      row.forEach((cell, ci) => {
        const td = document.createElement('td')
        td.appendChild(makeCell(ri, ci, cell))
        tr.appendChild(td)
      })
      tbody.appendChild(tr)
    })
    const addTr = document.createElement('tr')
    const addGutterL = document.createElement('td')
    addGutterL.className = 'table-editor-reorder-gutter'
    addTr.appendChild(addGutterL)
    const addTd = document.createElement('td')
    addTd.colSpan = cols
    const addRowBtn = document.createElement('button')
    addRowBtn.type = 'button'
    addRowBtn.className = 'table-editor-add-row'
    addRowBtn.innerHTML = `${iconSvg('plus', 16)}<span>${t('tableAddRow')}</span>`
    addRowBtn.addEventListener('click', () => changeGrid(addRow(draft), draft.body.length, 0))
    addTd.appendChild(addRowBtn)
    addTr.appendChild(addTd)
    tbody.appendChild(addTr)

    grid.append(thead, tbody)
    bodyEl.appendChild(grid)
    columns.forEach((_, col) => alignColumn(col))
    fitGrid()
  }

  cancelBtn.addEventListener('click', () => finish(false))
  sourceBtn.addEventListener('click', () => finish(true, true))
  doneBtn.addEventListener('click', () => finish(true))
  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop) finish(false)
  })
  document.addEventListener('keydown', onKey, true)

  document.body.appendChild(backdrop)
  renderGrid()
  observer.observe(bodyEl)
  // 从块菜单或表格留白进入时，没有具体的格子，仍落在首格。
  const at = opts.initialCell
  const start = at && columns[at.col]?.[at.row + 1]
  releaseFocus = trapDialogFocus(card, start ?? columns[0]?.[0])
  start?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
}
