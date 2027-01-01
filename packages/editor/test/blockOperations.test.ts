import { describe, expect, test } from 'bun:test'
import { createSourceDocument, parseBlocks, serialize, type BlockView } from '@lector/core'
import { EditorState } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import { sessionIsDirty } from '../src/sessionDirty.ts'
import { rebaseBlocks, refreshBlockDirty } from '../src/blockBaseline.ts'
import { createBlockText } from '../src/blockText.ts'
import { createBlockOperations } from '../src/blockOperations.ts'
import { createDocumentSession, documentVersion, type DocumentSession } from '../src/documentSession.ts'
import { acceptSave, captureBlockSave } from '../src/saveSnapshot.ts'
import type { CaretIntent } from '../src/caretNavigation.ts'

function makeSession(text: string): DocumentSession {
  const source = createSourceDocument('/t/doc.md', text, 0)
  const session = createDocumentSession()
  session.source = source
  session.blocks = parseBlocks(source.text)
  session.originals = new Map(session.blocks.map((b) => [b.id, b.raw] as const))
  return session
}

function makeOps(session: DocumentSession, overrides: Partial<Parameters<typeof createBlockOperations>[0]> = {}) {
  const focusCalls: { id: string | null; intent: CaretIntent | undefined }[] = []
  const ops = createBlockOperations({
    session, text: createBlockText(session),
    markDirty: () => {
      session.dirty = sessionIsDirty(session.blocks, session.structuralDirty)
    },
    render: () => Promise.resolve(),
    focusBlock: (id) => {
      session.focusedId = id
    },
    forgetBlockViews: () => {},
    focusAfterStructuralEdit: (id, intent) => {
      focusCalls.push({ id, intent })
      session.focusedId = id
    },
    insertImageMarkdownAtCaret: () => {},
    onUndo: () => {},
    wholeText: () => serialize(session.blocks),
    ...overrides,
  })
  return { ops, focusCalls }
}

function fakeView(doc: string, head = doc.length, composing = false): EditorView {
  return { state: EditorState.create({ doc, selection: { anchor: head } }), composing } as EditorView
}

const DOC = '# 标题\n\n第一段\n\n第二段\n\n- [ ] 任务\n- [ ] 任务\n'

for (const insert of ['insertParagraphBefore', 'insertParagraphAfter', 'insertMermaidAfter'] as const) {
  test(`${insert} 保存后撤销必须标脏，重做回已存版本才判净`, () => {
    const session = makeSession('甲\n\n乙')
    const { ops } = makeOps(session)
    ops[insert](session.blocks[0]!.id)
    const snapshot = captureBlockSave(session, documentVersion(session))
    expect(acceptSave(session, snapshot, '/t/doc.md', 1)).toBe(true)
    rebaseBlocks(session, snapshot)
    expect(refreshBlockDirty(session)).toBe(false)
    expect(ops.undoBlockOp()).toBe(true)
    expect(serialize(session.blocks)).toBe('甲\n\n乙')
    expect(refreshBlockDirty(session)).toBe(true)
    expect(ops.redoFallback()).toBe(true)
    expect(serialize(session.blocks)).toBe(snapshot.text)
    expect(refreshBlockDirty(session)).toBe(false)
  })
}

describe('deleteBlock', () => {
  test('删中间内容块带走其后空白缝，其余块字节不变', () => {
    const s = makeSession(DOC)
    const { ops } = makeOps(s)
    const target = s.blocks.find((b) => b.raw === '第一段')!
    ops.deleteBlock(target.id)
    const raws = s.blocks.map((b) => b.raw)
    expect(raws.includes('第一段')).toBe(false)
    expect(serialize(s.blocks)).toBe('# 标题\n\n第二段\n\n- [ ] 任务\n- [ ] 任务\n')
    expect(s.dirty).toBe(true)
  })

  test('撤销删除恢复原始序列化', () => {
    const s = makeSession(DOC)
    const { ops } = makeOps(s)
    const target = s.blocks.find((b) => b.raw === '第二段')!
    ops.deleteBlock(target.id)
    expect(ops.undoBlockOp()).toBe(true)
    expect(serialize(s.blocks)).toBe(DOC)
  })

  test('最后一个内容块不可删：清空成空段落且可撤销', () => {
    const s = makeSession('仅一段\n')
    const { ops } = makeOps(s)
    const only = s.blocks.find((b) => b.kind !== 'unknown')!
    ops.deleteBlock(only.id)
    expect(s.blocks.length).toBe(2)
    expect(s.blocks[0]!.kind).toBe('paragraph')
    expect(s.blocks[0]!.raw).toBe('')
    expect(s.dirty).toBe(true)
    ops.undoBlockOp()
    expect(s.blocks[0]!.raw).toBe('仅一段')
  })
})

/**
 * 相邻两个内容块之间在**序列化后的文本里**必须至少隔着一个换行。
 *
 * 为什么单独立一条判据：块数组就是文档文本的顺序，而块与块之间的换行住在单独的
 * gap 块里（块自己的 raw 不含尾部换行）。插入时把顺序插反——段落在前、缝隙在后——
 * 编辑时完全看不出来（渲染是按块建 DOM，每块各占一行），只有在保存后的字节里才现形：
 * 新段落粘在上一块的同一行。断言「块数组里 para 在 gap 前面」是抓不到这个的
 * （原来那条测试就是这么写的，所以这个 bug 一路漏到了保存）。
 */
function gapsBetweenContentBlocks(blocks: readonly BlockView[], text: string): string[] {
  const gaps: string[] = []
  let cursor = 0
  let prevEnd: number | null = null
  for (const b of blocks) {
    if (b.kind === 'unknown' && b.raw.trim() === '') continue
    const at = text.indexOf(b.raw, cursor)
    if (at < 0) continue
    if (prevEnd !== null) gaps.push(text.slice(prevEnd, at))
    prevEnd = at + b.raw.length
    cursor = prevEnd
  }
  return gaps
}

describe('插入的块不能和相邻块粘在同一行', () => {
  test('在 H2 后插入段落：存盘后是「## 标题\\n\\n新段落」，不是「## 标题新段落」', () => {
    const s = makeSession('# 标题\n\n正文\n')
    const { ops } = makeOps(s)
    const h1 = s.blocks.find((b) => b.kind === 'heading')!
    ops.insertParagraphAfter(h1.id)
    // 用户在新段落里打字（走 setBlockRaw，与 CM 里输入等价）
    ops.setBlockRaw(s.blocks.find((b) => b.id === s.focusedId)!, '新段落')
    const text = serialize(s.blocks)
    expect(text).toContain('# 标题\n\n新段落')
    expect(text).not.toContain('# 标题新段落')
  })

  test('在块前插入段落：存盘后新段落自成一行', () => {
    const s = makeSession('# 标题\n\n正文\n')
    const { ops } = makeOps(s)
    const para = s.blocks.find((b) => b.raw === '正文')!
    ops.insertParagraphBefore(para.id)
    ops.setBlockRaw(s.blocks.find((b) => b.id === s.focusedId)!, '新段落')
    const text = serialize(s.blocks)
    expect(text).toContain('新段落\n\n正文')
    expect(text).not.toContain('新段落正文')
  })

  test('插入 mermaid 模板后同样自成一行', () => {
    const s = makeSession('# 标题\n\n正文\n')
    const { ops } = makeOps(s)
    const h1 = s.blocks.find((b) => b.kind === 'heading')!
    ops.insertMermaidAfter(h1.id)
    const text = serialize(s.blocks)
    expect(text).toMatch(/^# 标题\n\n```mermaid/)
  })

  test('文档末尾没有换行、且插在最后一块之后：仍然自成一行', () => {
    // testdata/no-trailing-newline.md 就是这种形状：末尾没有空行缝可借，
    // 插入时那对新块必须自己带缝（缝在前），不能指望后面有 gap 兜底。
    const s = makeSession('甲')
    const { ops } = makeOps(s)
    const last = s.blocks.filter((b) => b.kind !== 'unknown').at(-1)!
    ops.insertParagraphAfter(last.id)
    ops.setBlockRaw(s.blocks.find((b) => b.id === s.focusedId)!, '新段落')
    expect(serialize(s.blocks)).toBe('甲\n\n新段落')
  })

  test('所有插入路径：相邻内容块之间都隔着换行', () => {
    const s = makeSession(DOC)
    const { ops } = makeOps(s)
    const h1 = s.blocks.find((b) => b.kind === 'heading')!
    ops.insertParagraphAfter(h1.id)
    ops.setBlockRaw(s.blocks.find((b) => b.id === s.focusedId)!, '甲')
    const para = s.blocks.find((b) => b.raw === '第二段')!
    ops.insertParagraphBefore(para.id)
    ops.setBlockRaw(s.blocks.find((b) => b.id === s.focusedId)!, '乙')
    const text = serialize(s.blocks)
    const gaps = gapsBetweenContentBlocks(s.blocks, text)
    expect(gaps.length).toBeGreaterThan(0)
    expect(gaps.filter((g) => !g.includes('\n'))).toEqual([])
  })
})

describe('insertParagraphBefore/After', () => {  test('插入保序，撤销只移除插入的块', () => {
    const s = makeSession(DOC)
    const { ops } = makeOps(s)
    const anchor = s.blocks.find((b) => b.raw === '第二段')!
    const idsBefore = s.blocks.map((b) => b.id)
    ops.insertParagraphBefore(anchor.id)
    const insertedIds = s.blocks.map((b) => b.id).filter((id) => !idsBefore.includes(id))
    expect(insertedIds.length).toBe(2)
    const idx = s.blocks.findIndex((b) => b.id === anchor.id)
    expect(s.blocks[idx - 2]!.kind).toBe('paragraph')
    expect(s.blocks[idx - 1]!.kind).toBe('unknown')
    expect(s.focusedId).toBe(insertedIds[0]!)
    ops.undoBlockOp()
    expect(s.blocks.map((b) => b.id)).toEqual(idsBefore)
    ops.insertParagraphAfter(anchor.id)
    const idxAfter = s.blocks.findIndex((b) => b.id === anchor.id)
    expect(idxAfter).toBe(idx - 2)
    // 在「后」插入是缝在前、段落在后：块的 raw 不含尾部换行，换行由 gap 块持有。
    // 这条以前断言的是 [anchor, paragraph, gap]（顺序反了），那正是「新段落粘在
    // 标题同一行」的来源——块数组看着没问题，序列化出来才发现。
    expect(s.blocks[idxAfter + 1]!.kind).toBe('unknown')
    expect(s.blocks[idxAfter + 2]!.kind).toBe('paragraph')
  })
})

describe('toggleTaskItem', () => {
  test('相同文字的两条任务按序号改对那一条，撤销还原', () => {
    const s = makeSession(DOC)
    const { ops } = makeOps(s)
    const list = s.blocks.find((b) => b.kind === 'list')!
    ops.toggleTaskItem(list, 1, true)
    expect(list.raw).toBe('- [ ] 任务\n- [x] 任务')
    ops.undoBlockOp()
    expect(list.raw).toBe('- [ ] 任务\n- [ ] 任务')
  })
})

describe('setBlockRaw', () => {
  test('改动标脏，写回原文即清脏', () => {
    const s = makeSession(DOC)
    const { ops } = makeOps(s)
    const para = s.blocks.find((b) => b.raw === '第一段')!
    ops.setBlockRaw(para, '改写')
    expect(para.dirty).toBe(true)
    expect(s.dirty).toBe(true)
    ops.setBlockRaw(para, '第一段')
    expect(para.dirty).toBe(false)
    expect(s.dirty).toBe(false)
  })
})

describe('splitBlock', () => {
  test('块末分裂：插入空段 + 缝，originals 登记，回调拿到新块 id', () => {
    const s = makeSession('# 标题\n\n正文\n')
    const { ops, focusCalls } = makeOps(s)
    const heading = s.blocks.find((b) => b.kind === 'heading')!
    const view = fakeView('# 标题')
    expect(ops.splitBlock(heading, view)).toBe(true)
    const ids = s.blocks.map((b) => b.id)
    const hi = s.blocks.findIndex((b) => b.id === heading.id)
    expect(s.blocks[hi + 1]!.kind).toBe('unknown')
    const emptyPara = s.blocks[hi + 2]!
    expect(emptyPara.kind).toBe('paragraph')
    expect(emptyPara.raw).toBe('')
    expect(s.blocks[hi + 3]!.kind).toBe('unknown')
    expect(s.originals.get(emptyPara.id)).toBe('')
    expect(focusCalls.length).toBe(1)
    expect(focusCalls[0]!.id).toBe(emptyPara.id)
    expect(focusCalls[0]!.intent).toBeUndefined()
    expect(s.structuralDirty).toBe(true)
    expect(ids.includes(emptyPara.id)).toBe(true)
  })

  test('引用块末尾已是空行时，再按回车离开并去掉那行空行', () => {
    const s = makeSession('> 甲\n\n后文\n')
    const { ops, focusCalls } = makeOps(s)
    const quote = s.blocks.find((b) => b.kind === 'blockquote')!
    expect(ops.splitBlock(quote, fakeView('> 甲'))).toBe(false)
    expect(ops.splitBlock(quote, fakeView('> 甲\n'))).toBe(true)
    expect(quote.raw).toBe('> 甲')
    expect(quote.kind).toBe('blockquote')
    const qi = s.blocks.findIndex((b) => b.id === quote.id)
    expect(s.blocks[qi + 2]!.kind).toBe('paragraph')
    expect(s.blocks[qi + 2]!.raw).toBe('')
    expect(focusCalls[0]!.id).toBe(s.blocks[qi + 2]!.id)
    expect(serialize(s.blocks).startsWith('> 甲\n')).toBe(true)
    expect(serialize(s.blocks)).toContain('后文')
  })

  test('列表空条目上按回车：去掉记号并在后面开一段', () => {
    const s = makeSession('- 甲\n\n后文\n')
    const { ops } = makeOps(s)
    const list = s.blocks.find((b) => b.kind === 'list')!
    expect(ops.splitBlock(list, fakeView('- 甲'))).toBe(false)
    expect(ops.splitBlock(list, fakeView('- 甲\n- '))).toBe(true)
    expect(list.raw).toBe('- 甲')
    expect(list.kind).toBe('list')
    const li = s.blocks.findIndex((b) => b.id === list.id)
    expect(s.blocks[li + 2]!.raw).toBe('')
  })

  test('行尾是未闭合围栏时不拆段', () => {
    const s = makeSession('正文\n')
    const { ops } = makeOps(s)
    const para = s.blocks.find((b) => b.kind === 'paragraph')!
    expect(ops.splitBlock(para, fakeView('```'))).toBe(false)
    expect(s.blocks.some((b) => b.raw === '')).toBe(false)
  })

  test('非块末 / 非段落标题不分裂', () => {
    const s = makeSession('# 标题\n\n正文\n')
    const { ops, focusCalls } = makeOps(s)
    const heading = s.blocks.find((b) => b.kind === 'heading')!
    const before = s.blocks.map((b) => b.id)
    expect(ops.splitBlock(heading, fakeView('# 标题', 2))).toBe(false)
    const list = makeSession('- a\n')
    const l = list.blocks.find((b) => b.kind === 'list')!
    const { ops: ops2 } = makeOps(list)
    expect(ops2.splitBlock(l, fakeView('- a'))).toBe(false)
    expect(s.blocks.map((b) => b.id)).toEqual(before)
    expect(focusCalls.length).toBe(0)
  })
})

describe('mergeBlock', () => {
  test('输入法组合期间退格不合块，确认后合块清理原文缓存', () => {
    const s = makeSession('甲\n')
    const { ops, focusCalls } = makeOps(s)
    ops.insertParagraphAfter(s.blocks[0]!.id)
    const gap = s.blocks[1]!
    const para = s.blocks[2]!
    expect(ops.mergeBlock(para, fakeView('', 0, true))).toBe(false)
    expect(focusCalls).toEqual([{ id: para.id, intent: undefined }])
    expect(s.originals.has(para.id)).toBe(true)
    expect(ops.mergeBlock(para, fakeView(''))).toBe(true)
    expect(s.originals.has(para.id)).toBe(false)
    expect(s.originals.has(gap.id)).toBe(false)
    expect(serialize(s.blocks)).toBe('甲\n')
  })

  test('块首空段 Backspace：吃掉前面的缝并与上一内容块合并', () => {
    const s = makeSession('甲\n')
    const { ops, focusCalls } = makeOps(s)
    const prev = s.blocks.find((b) => b.raw === '甲')!
    ops.insertParagraphAfter(prev.id)
    const emptyPara = s.blocks.find((b) => b.kind === 'paragraph' && b.raw === '')!
    const view = fakeView('', 0)
    expect(ops.mergeBlock(emptyPara, view)).toBe(true)
    expect(s.blocks.find((b) => b.id === emptyPara.id)).toBeUndefined()
    expect(s.blocks.filter((b) => b.raw === '' && b.kind === 'paragraph').length).toBe(0)
    // 回到插入前的字节：'甲\n'。
    // 这条以前期望 '甲\n\n\n'——那是按「空段落排在缝前面」的旧顺序算出来的：
    // 空段被吃掉、后插的那条缝留在原地，凭空多一行。顺序修正后，Backspace
    // 撤掉的正是刚才那一次插入，一个字节都不多。
    expect(serialize(s.blocks)).toBe('甲\n')
    expect(focusCalls).toEqual([
      { id: emptyPara.id, intent: undefined },
      { id: prev.id, intent: { mode: 'end' } },
    ])
    expect(s.structuralDirty).toBe(true)
  })

  test('非空块不合并', () => {
    const s = makeSession(DOC)
    const { ops, focusCalls } = makeOps(s)
    const para = s.blocks.find((b) => b.raw === '第二段')!
    const before = s.blocks.map((b) => b.id)
    expect(ops.mergeBlock(para, fakeView('第二段', 0))).toBe(false)
    expect(s.blocks.map((b) => b.id)).toEqual(before)
    expect(focusCalls.length).toBe(0)
  })
})

describe('结构操作的边界', () => {
  test('首段为空时合到下一段开头，撤销恢复前导空白和原段落', () => {
    const s = makeSession('甲\n\n乙')
    const { ops, focusCalls } = makeOps(s)
    const first = s.blocks[0]!
    const last = s.blocks[2]!
    ops.setBlockRaw(first, '')
    expect(ops.mergeBlock(first, fakeView(''))).toBe(true)
    expect(serialize(s.blocks)).toBe('乙')
    expect(ops.undoBlockOp()).toBe(true)
    expect(serialize(s.blocks)).toBe('\n\n乙')
    expect(focusCalls).toEqual([
      { id: last.id, intent: { mode: 'start' } },
      { id: first.id, intent: { mode: 'start' } },
    ])
  })

  test('中间和末尾插图均保留相邻正文的分隔，回写后不重放临时地址', () => {
    const s = makeSession('甲\n\n乙')
    const { ops } = makeOps(s)
    ops.insertAfterBlock(s.blocks[0]!.id, '![](pending)')
    expect(serialize(s.blocks)).toBe('甲\n\n![](pending)\n\n乙')
    ops.setBlockRaw(s.blocks[2]!, '![](a.png)')
    ops.appendImageParagraph('![](b.png)')
    expect(serialize(s.blocks)).toBe('甲\n\n![](a.png)\n\n乙\n\n![](b.png)')
    expect(ops.undoBlockOp()).toBe(false)
    expect(ops.redoFallback()).toBe(false)
  })

  test('退出列表后撤销恢复空项和原缝，重做仍落到新段落', () => {
    const s = makeSession('- 甲\n\n乙')
    const { ops, focusCalls } = makeOps(s)
    const list = s.blocks[0]!
    ops.setBlockRaw(list, '- 甲\n- ')
    const before = serialize(s.blocks)
    expect(ops.splitBlock(list, fakeView(list.raw))).toBe(true)
    const inserted = s.focusedId
    expect(serialize(s.blocks)).toBe('- 甲\n\n\n\n乙')
    expect(ops.undoBlockOp()).toBe(true)
    expect(serialize(s.blocks)).toBe(before)
    expect(s.originals.has(inserted!)).toBe(false)
    expect(ops.redoFallback()).toBe(true)
    expect(s.originals.get(inserted!)).toBe('')
    expect(focusCalls).toEqual([
      { id: inserted, intent: undefined },
      { id: list.id, intent: { mode: 'end' } },
      { id: inserted, intent: undefined },
    ])
  })

  test('合段保留非空 unknown，撤销接回原块对象和空白缝', () => {
    const s = makeSession('原文\n\n乙')
    const { ops } = makeOps(s)
    const [first, gap, last] = s.blocks
    first!.kind = 'unknown'
    ops.setBlockRaw(last!, '')
    expect(ops.mergeBlock(last!, fakeView(''))).toBe(true)
    expect(serialize(s.blocks)).toBe('原文')
    expect(s.focusedId).toBe(first!.id)
    expect(ops.undoBlockOp()).toBe(true)
    expect(s.blocks[1]).toBe(gap!)
    expect(s.blocks[2]).toBe(last!)
    expect(serialize(s.blocks)).toBe('原文\n\n')
    expect(ops.redoFallback()).toBe(true)
    expect(serialize(s.blocks)).toBe('原文')
  })

  test('排空解析时换文档，即使锚点 id 复用也不再插段', () => {
    const s = makeSession('旧')
    const id = s.blocks[0]!.id
    const { ops } = makeOps(s, {
      beforeStructuralEdit() {
        s.sessionId++
        s.blocks = makeSession('新').blocks
        s.blocks[0]!.id = id
      },
    })
    ops.insertParagraphBefore(id)
    expect(serialize(s.blocks)).toBe('新')
    expect(ops.undoBlockOp()).toBe(false)
  })

  test('整篇承载期间不改隐藏块表，图片插入转交当前光标', () => {
    const s = makeSession(DOC)
    const images: string[] = []
    const { ops } = makeOps(s, {
      blocksMounted: () => false,
      insertImageMarkdownAtCaret: md => images.push(md),
    })
    const first = s.blocks[0]!
    ops.deleteBlock(first.id)
    ops.setBlockRaw(first, '旧回调')
    ops.insertAfterBlock(first.id, '![](a.png)')
    expect(serialize(s.blocks)).toBe(DOC)
    expect(images).toEqual(['![](a.png)'])
    expect(ops.undoBlockOp()).toBe(false)
  })
})

describe('块内容修改的边界', () => {
  test('相同 id 的旧块和过期原文不能覆盖新内容或触发通知', () => {
    const s = makeSession('- [ ] 任务')
    const { ops } = makeOps(s)
    const block = s.blocks[0]!
    const stale = { ...block }
    ops.toggleTaskItem(stale, 0, true)
    ops.setBlockRaw(stale, '新')
    expect(stale.raw).toBe(block.raw)
    expect(ops.editBlock(block, '旧', '新', '修改')).toBe(false)
    expect(block.raw).toBe('- [ ] 任务')
    expect(s.dirty).toBe(false)
    expect(ops.undoBlockOp()).toBe(false)
  })

  test('已勾选的大写 X 和相同原文均不产生历史，也不冲掉重做', () => {
    const s = makeSession('- [X] 任务')
    const { ops } = makeOps(s)
    const block = s.blocks[0]!
    ops.toggleTaskItem(block, 0, false)
    expect(ops.undoBlockOp()).toBe(true)
    ops.toggleTaskItem(block, 0, true)
    expect(ops.editBlock(block, block.raw, block.raw, '修改')).toBe(true)
    expect(block.raw).toBe('- [X] 任务')
    expect(s.dirty).toBe(false)
    expect(ops.redoFallback()).toBe(true)
    expect(block.raw).toBe('- [ ] 任务')
  })

  test('撤销整块修改不能覆盖后续输入，输入撤回后仍能撤销块操作', () => {
    const s = makeSession('甲')
    const { ops } = makeOps(s)
    const block = s.blocks[0]!
    ops.editBlock(block, '甲', '乙', '修改')
    ops.setBlockRaw(block, '乙丙')
    expect(ops.undoBlockOp()).toBe(false)
    expect(block.raw).toBe('乙丙')
    expect(ops.redoFallback()).toBe(false)
    ops.setBlockRaw(block, '乙')
    expect(ops.undoBlockOp()).toBe(true)
    expect(block.raw).toBe('甲')
  })
})

function makeOpsWithMode(session: DocumentSession) {
  const restored: string[] = []
  let text = serialize(session.blocks)
  const { ops } = makeOps(session, {
    replaceWholeDocument: raw => restored.push(raw),
    wholeText: () => text,
  })
  return { ops, restored, setText: (t: string) => { text = t } }
}

describe('撤销栈清理', () => {
  test('clearUndo：两条栈全清（换文档后旧文件的历史绝不能漏进新文档）', () => {
    const s = makeSession(DOC)
    const { ops, restored } = makeOpsWithMode(s)
    const h1 = s.blocks.find((b) => b.kind === 'heading')!
    ops.insertParagraphAfter(h1.id)
    ops.pushModeSwitchUndo('上一篇的正文')
    ops.clearUndo()
    expect(ops.undoBlockOp()).toBe(false)
    expect(ops.undoModeSwitch()).toBe(false)
    expect(restored).toEqual([])
  })

  test('超大快照不压栈，并清掉已有快照（防止旧正文盖掉没留下快照的新编辑）', () => {
    const s = makeSession(DOC)
    const { ops, restored } = makeOpsWithMode(s)
    ops.pushModeSwitchUndo('正常快照')
    // 超过 1MB 的整篇快照不记——但不能只跳过：留着旧快照，⌘Z 会拿它盖新编辑
    ops.pushModeSwitchUndo('x'.repeat(1_000_001))
    expect(ops.undoModeSwitch()).toBe(false)
    expect(restored).toEqual([])
  })

  test('正常大小的切档快照仍然可撤', () => {
    const s = makeSession(DOC)
    const { ops, restored } = makeOpsWithMode(s)
    ops.pushModeSwitchUndo('切档前的正文')
    expect(ops.undoModeSwitch()).toBe(true)
    expect(restored).toEqual(['切档前的正文'])
  })

  test('discardBlockOps：只清块级栈，切档快照保留', () => {
    const s = makeSession(DOC)
    const { ops, restored } = makeOpsWithMode(s)
    const h1 = s.blocks.find((b) => b.kind === 'heading')!
    ops.insertParagraphAfter(h1.id)
    ops.pushModeSwitchUndo('切档前的正文')
    // 块表重建后块级项失效，但切档快照（整篇正文）仍然有效
    ops.discardBlockOps()
    expect(ops.undoBlockOp()).toBe(false)
    expect(ops.undoModeSwitch()).toBe(true)
    expect(restored).toEqual(['切档前的正文'])
  })
})

describe('重做 redoFallback', () => {
  test('勾选任务：撤销 → 重做往返，redo 之后 ⌘Z 又能撤', () => {
    const s = makeSession(DOC)
    const { ops } = makeOps(s)
    const list = s.blocks.find((b) => b.kind === 'list')!
    ops.toggleTaskItem(list, 1, true)
    expect(list.raw).toBe('- [ ] 任务\n- [x] 任务')
    expect(ops.undoBlockOp()).toBe(true)
    expect(list.raw).toBe('- [ ] 任务\n- [ ] 任务')
    // 正文没动过，基线对上：重做把勾选放回来
    expect(ops.redoFallback()).toBe(true)
    expect(list.raw).toBe('- [ ] 任务\n- [x] 任务')
    // 重做把撤销闭包塞回了块级栈：再按 ⌘Z 还能撤
    expect(ops.undoBlockOp()).toBe(true)
    expect(list.raw).toBe('- [ ] 任务\n- [ ] 任务')
  })

  test('删除块：撤销 → 重做把同一批块再摘走', () => {
    const s = makeSession(DOC)
    const { ops } = makeOps(s)
    const target = s.blocks.find((b) => b.raw === '第二段')!
    ops.deleteBlock(target.id)
    const deleted = serialize(s.blocks)
    expect(deleted).not.toContain('第二段')
    ops.undoBlockOp()
    expect(serialize(s.blocks)).toBe(DOC)
    expect(ops.redoFallback()).toBe(true)
    expect(serialize(s.blocks)).toBe(deleted)
  })

  test('插入段落：撤销 → 重做按原锚点插回同一对块', () => {
    const s = makeSession(DOC)
    const { ops } = makeOps(s)
    const anchor = s.blocks.find((b) => b.raw === '第二段')!
    ops.insertParagraphAfter(anchor.id)
    const inserted = serialize(s.blocks)
    expect(s.focusedId).not.toBeNull()
    const paraId = s.focusedId!
    ops.undoBlockOp()
    expect(serialize(s.blocks)).toBe(DOC)
    expect(ops.redoFallback()).toBe(true)
    expect(serialize(s.blocks)).toBe(inserted)
    expect(s.blocks.some((b) => b.id === paraId)).toBe(true)
    // 重做复现「插完直接写」的落点
    expect(s.focusedId).toBe(paraId)
  })

  test('切档快照：撤销 → 重做回放「撤销那一刻」的正文', () => {
    const s = makeSession(DOC)
    const { ops, restored, setText } = makeOpsWithMode(s)
    setText('切档后被改过的正文')
    ops.pushModeSwitchUndo('切档前的正文')
    expect(ops.undoModeSwitch()).toBe(true)
    expect(restored).toEqual(['切档前的正文'])
    // 重做的目标不是 before，是撤销那一刻的 wholeText
    expect(ops.redoFallback()).toBe(true)
    expect(restored).toEqual(['切档前的正文', '切档后被改过的正文'])
    // 同一条撤销塞回切档栈：⌘Z 又能撤
    expect(ops.undoModeSwitch()).toBe(true)
    expect(restored).toEqual(['切档前的正文', '切档后被改过的正文', '切档前的正文'])
  })

  test('撤销之后又压了新动作：重做链作废', () => {
    const s = makeSession(DOC)
    const { ops } = makeOps(s)
    const list = s.blocks.find((b) => b.kind === 'list')!
    ops.toggleTaskItem(list, 1, true)
    ops.undoBlockOp()
    // 新动作落地 = 重做链死（通例：new action kills redo）
    const h1 = s.blocks.find((b) => b.kind === 'heading')!
    ops.insertParagraphAfter(h1.id)
    expect(ops.redoFallback()).toBe(false)
  })

  test('撤销之后正文被改动（基线不符）：重做不许回放', () => {
    const s = makeSession(DOC)
    const { ops, restored, setText } = makeOpsWithMode(s)
    setText('切档后的正文')
    ops.pushModeSwitchUndo('切档前的正文')
    expect(ops.undoModeSwitch()).toBe(true)
    // 模拟「撤销之后又有改动」：打字 / CM 撤销 / 存盘换基线都算，文本比对全覆盖
    setText('撤销之后又被改过')
    expect(ops.redoFallback()).toBe(false)
    // 整条重做链作废：再按也没有可放的
    expect(ops.redoFallback()).toBe(false)
    expect(restored).toEqual(['切档前的正文'])
  })

  test('discardBlockOps：块级重做项随块表一起丢，切档重做项保留', () => {
    const s = makeSession(DOC)
    const { ops, restored, setText } = makeOpsWithMode(s)
    const h1 = s.blocks.find((b) => b.kind === 'heading')!
    ops.insertParagraphAfter(h1.id)
    setText('切档后的正文')
    ops.pushModeSwitchUndo('切档前的正文')
    // 先撤块级再撤切档：重做栈里块级项在底、切档项在顶
    expect(ops.undoBlockOp()).toBe(true)
    expect(ops.undoModeSwitch()).toBe(true)
    // 块表重建：块级撤销/重做都失效；切档重做只需要 replaceWholeDocument，保留
    ops.discardBlockOps()
    expect(ops.redoFallback()).toBe(true)
    expect(restored).toEqual(['切档前的正文', '切档后的正文'])
    expect(ops.redoFallback()).toBe(false)
  })

  test('clearUndo：撤销栈与重做栈一起清（换文档不漏旧历史）', () => {
    const s = makeSession(DOC)
    const { ops, restored, setText } = makeOpsWithMode(s)
    const list = s.blocks.find((b) => b.kind === 'list')!
    ops.toggleTaskItem(list, 1, true)
    setText('切档后的正文')
    ops.pushModeSwitchUndo('切档前的正文')
    ops.undoBlockOp()
    ops.undoModeSwitch()
    ops.clearUndo()
    expect(ops.undoBlockOp()).toBe(false)
    expect(ops.undoModeSwitch()).toBe(false)
    expect(ops.redoFallback()).toBe(false)
    expect(restored).toEqual(['切档前的正文'])
  })
})

describe('实例隔离', () => {
  test('两个工厂各管各的 session / 撤销栈 / id 序列', () => {
    const s1 = makeSession('# 甲\n')
    const s2 = makeSession('# 乙\n')
    const a = makeOps(s1)
    const b = makeOps(s2)
    const h1 = s1.blocks.find((x) => x.kind === 'heading')!
    const h2 = s2.blocks.find((x) => x.kind === 'heading')!
    a.ops.insertParagraphAfter(h1.id)
    a.ops.insertParagraphAfter(h1.id)
    b.ops.insertParagraphBefore(h2.id)
    const ids1 = s1.blocks.map((x) => x.id)
    const ids2 = s2.blocks.map((x) => x.id)
    expect(ids1).toContain('e4')
    expect(ids2).toContain('e2')
    expect(ids2).not.toContain('e3')
    b.ops.undoBlockOp()
    expect(serialize(s2.blocks)).toBe('# 乙\n')
    expect(serialize(s1.blocks)).toBe('# 甲\n\n\n\n\n')
    a.ops.undoBlockOp()
    a.ops.undoBlockOp()
    expect(serialize(s1.blocks)).toBe('# 甲\n')
  })
})
