// GFM 表格模型：网格弹窗的正确性全压在这份纯函数上。
// 用例移植自 notefast 的 tableModel.test.ts（行为契约一致）。

import { describe, expect, test } from 'bun:test'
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
  serializeTable,
  serializeTableEdit,
  setCell,
  setColumnAlign,
  tablesEqual,
} from '../src/tableModel.ts'

describe('parseTable / serializeTable', () => {
  test('四种对齐写回 GFM，单改对齐保留空格、短横线、代码与换行', () => {
    const source = '名称 |  规格  | 价格 | 备注\n:----- | --- | ---: | :--:\n`a\\|b`| 大<br/>小 | 10 | x\n'
    const original = parseTable(source.trimEnd().split('\n'))
    let draft = setColumnAlign(original, 0, 'none')
    draft = setColumnAlign(draft, 1, 'right')
    draft = setColumnAlign(draft, 2, 'center')
    draft = setColumnAlign(draft, 3, 'left')
    const result = serializeTableEdit(source, original, draft)
    expect(result).toBe(source.replace(':----- | --- | ---: | :--:', '----- | ---: | :---: | :--'))
    expect(parseTable(result.split('\n')).aligns).toEqual(['none', 'right', 'center', 'left'])
    expect(original.aligns).toEqual(['left', 'none', 'right', 'center'])
    expect(setColumnAlign(original, 4, 'right')).toBe(original)
    expect(setColumnAlign(original, 0, 'left')).toBe(original)
  })

  test('对齐跟随列移动，混合编辑仍能还原，撤回对齐后使用原文', () => {
    const source = '|A|B|\n|---|---|\n|1|2|'
    const original = parseTable(source.split('\n'))
    const aligned = setColumnAlign(original, 1, 'center')
    expect(serializeTableEdit(source, original, setColumnAlign(aligned, 1, 'none'))).toBe(source)
    const moved = moveCol(setCell(aligned, 0, 1, '一\n二'), 1, 0)
    expect(serializeTableEdit(source, original, moved)).toBe('| B | A |\n| :---: | --- |\n| 一<br />二 | 1 |')
  })

  test('只把实际换行标签转成多行文本，代码、转义、属性和链接标题保留', () => {
    expect(cellEditorText('甲<br>**乙<BR />丙**<br/><br />')).toBe('甲\n**乙\n丙**\n\n')
    expect(cellEditorText('<br />')).toBe('\n')
    const literal = '`<br>` ``a`<br />`` \\<br> <br id="x"> [a](x "<br>")'
    expect(cellEditorText(literal + '<br>尾')).toBe(literal + '\n尾')
  })

  test('表头和正文多行写回同一物理行，不改相邻格的标签写法', () => {
    let table = parseTable(['| A | B<br>C |', '|---|---|', '| 1 | 2<BR/>3 |'])
    table = setCell(table, -1, 0, '一\n二')
    table = setCell(table, 0, 0, '甲\r\n乙|丙\n')
    expect(serializeTable(table)).toBe('| 一<br />二 | B<br>C |\n| --- | --- |\n| 甲<br />乙\\|丙<br /> | 2<BR/>3 |')
  })

  test('基本 GFM 表格 roundtrip 单元格与对齐', () => {
    const lines = ['| 名称 | 数量 |', '| :--- | ---: |', '| 苹果 | 3 |']
    const table = parseTable(lines)
    expect(table.header).toEqual(['名称', '数量'])
    expect(table.aligns).toEqual(['left', 'right'])
    expect(table.body).toEqual([['苹果', '3']])
    const again = parseTable(serializeTable(table).split('\n'))
    expect(again.header).toEqual(table.header)
    expect(again.aligns).toEqual(table.aligns)
    expect(again.body).toEqual(table.body)
  })

  test('无冒号分隔行解析为 none 对齐', () => {
    const table = parseTable(['| a | b |', '| --- | --- |', '| 1 | 2 |'])
    expect(table.aligns).toEqual(['none', 'none'])
  })

  test('单元格内管道符 \\| 解析为字面 |，序列化再转义', () => {
    const table = parseTable(['| a \\| b | c |', '| --- | --- |', '| x | y |'])
    expect(table.header).toEqual(['a | b', 'c'])
    const md = serializeTable(table)
    expect(md).toContain('a \\| b')
    expect(parseTable(md.split('\n')).header).toEqual(['a | b', 'c'])
  })

  test('代码 span 里的管道 `` `|` `` 不增列', () => {
    const table = parseTable([
      '| 字符 | 转义写法 | 效果 |',
      '| --- | --- | --- |',
      '| `|` | `\\|` | \\|不是表格分隔 |',
    ])
    expect(table.body[0]).toEqual(['`|`', '`|`', '|不是表格分隔'])
  })

  test('类型联合 number \\| string 保持单格四列表', () => {
    const table = parseTable([
      '| prop | 类型 | 默认 | 说明 |',
      '| --- | --- | --- | --- |',
      '| `minSize` | `number \\| string` | `0` | 最小尺寸 |',
    ])
    expect(table.header).toHaveLength(4)
    expect(table.body[0]).toEqual(['`minSize`', '`number | string`', '`0`', '最小尺寸'])
  })

  test('参差行列按表头列数补齐空单元格', () => {
    const table = padTable(parseTable(['| a | b | c |', '|---|---|---|', '| 1 | 2 |']))
    expect(table.body[0]).toEqual(['1', '2', ''])
  })
})

describe('tablesEqual', () => {
  test('仅空白差异视为相等', () => {
    const a = parseTable(['| a | b |', '|---|---|', '| 1 | 2 |'])
    const b = parseTable(['|  a  | b |', '| --- | --- |', '| 1 | 2 |'])
    expect(tablesEqual(a, b)).toBe(true)
  })

  test('改单元格后不相等', () => {
    const a = parseTable(['| a | b |', '|---|---|', '| 1 | 2 |'])
    const b = setCell(a, 0, 0, '9')
    expect(tablesEqual(a, b)).toBe(false)
  })
})

describe('grid mutations', () => {
  const base = () => parseTable(['| a | b |', '|---|---|', '| 1 | 2 |'])

  test('setCell 改表头（row = -1）与表体', () => {
    let t = setCell(base(), -1, 0, 'A')
    t = setCell(t, 0, 1, 'X')
    expect(t.header[0]).toBe('A')
    expect(t.body[0]?.[1]).toBe('X')
  })

  test('addRow 默认追加空行', () => {
    const t = addRow(base())
    expect(t.body).toHaveLength(2)
    expect(t.body[1]).toEqual(['', ''])
  })

  test('addCol 默认追加空列并保留对齐长度', () => {
    const t = addCol(base())
    expect(t.header).toEqual(['a', 'b', ''])
    expect(t.aligns).toHaveLength(3)
    expect(t.body[0]).toEqual(['1', '2', ''])
  })

  test('左右移列连同对齐与参差行一起移动，支持在最左侧插入', () => {
    const t = parseTable(['| a | b | c |', '|:---|---:|:---:|', '| 1 | 2 |', '| X | Y | Z |'])
    const moved = moveCol(t, 0, 2)
    expect(moved).toEqual({
      header: ['b', 'c', 'a'], aligns: ['right', 'center', 'left'], body: [['2', '', '1'], ['Y', 'Z', 'X']],
    })
    expect(moveCol(moved, 2, 0)).toEqual(padTable(t))
    expect(moveCol(t, 0, -1)).toEqual(padTable(t))
    expect(moveCol(t, 2, 3)).toEqual(padTable(t))
    expect(deleteCol(addCol(t, 0), 0)).toEqual(padTable(t))
    expect(addCol(t, 0).header).toEqual(['', 'a', 'b', 'c'])
  })

  test('deleteRow 可删到 0 行', () => {
    const t = deleteRow(base(), 0)
    expect(t.body).toEqual([])
  })

  test('deleteCol 拒绝删到 0 列', () => {
    let t = deleteCol(base(), 1)
    expect(t.header).toEqual(['a'])
    t = deleteCol(t, 0)
    expect(t.header).toEqual(['a'])
  })

  test('删行加行后序列化仍是合法 GFM', () => {
    let t = addRow(base())
    t = deleteRow(t, 0)
    t = addCol(t)
    const md = serializeTable(t)
    const lines = md.split('\n')
    expect(lines[1]).toBe('| --- | --- | --- |')
    expect(parseTable(lines).body).toEqual([['', '', '']])
  })

  test('moveRow 下移：目标行与中间行顺延', () => {
    const t = parseTable(['| a |', '|---|', '| 1 |', '| 2 |', '| 3 |'])
    const moved = moveRow(t, 0, 2)
    expect(moved.body.map((r) => r[0])).toEqual(['2', '3', '1'])
  })

  test('moveRow 上移对称', () => {
    const t = parseTable(['| a |', '|---|', '| 1 |', '| 2 |', '| 3 |'])
    const moved = moveRow(t, 2, 0)
    expect(moved.body.map((r) => r[0])).toEqual(['3', '1', '2'])
  })

  test('moveRow 越界 / 原地返回等价表', () => {
    const t = parseTable(['| a |', '|---|', '| 1 |', '| 2 |'])
    expect(moveRow(t, 0, 5).body).toEqual(t.body)
    expect(moveRow(t, -1, 0).body).toEqual(t.body)
    expect(moveRow(t, 1, 1).body).toEqual(t.body)
  })

  test('moveRow 后序列化仍是合法 GFM（roundtrip）', () => {
    const t = parseTable(['| a | b |', '|---|---|', '| 1 | 2 |', '| 3 | 4 |'])
    const md = serializeTable(moveRow(t, 1, 0))
    expect(parseTable(md.split('\n')).body).toEqual([
      ['3', '4'],
      ['1', '2'],
    ])
  })
})
