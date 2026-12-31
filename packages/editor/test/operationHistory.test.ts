import { describe, expect, test } from 'bun:test'
import { createOperationHistory, type OperationHistoryHost } from '../src/operationHistory.ts'

function setup(overrides: Partial<OperationHistoryHost> = {}) {
  const log: string[] = []
  let text = '甲'
  const history = createOperationHistory({
    markDirty() { log.push('变更 ' + text) },
    async render() { log.push('绘制 ' + text) },
    onUndo(label) { log.push('撤销 ' + label) },
    wholeText: () => text,
    ...overrides,
  })
  const edit = {
    label: '修改',
    undo() { text = '甲'; return true },
    redo() { text = '乙'; return true },
  }
  return { history, log, edit }
}

describe('块操作历史', () => {
  test('执行、撤销和重做各发布一次最终正文', () => {
    const { history, log, edit } = setup()
    expect(history.applyBlockEdit(edit)).toBe(true)
    expect(history.undoBlockOp()).toBe(true)
    expect(history.redoFallback()).toBe(true)
    expect(log).toEqual([
      '变更 乙', '绘制 乙',
      '变更 甲', '绘制 甲', '撤销 修改',
      '变更 乙', '绘制 乙',
    ])
  })

  test('变更订阅者可以立即撤销，外层不会再补一次绘制', () => {
    let notices = 0
    const { history, log, edit } = setup({
      markDirty() {
        if (++notices === 1) expect(history.undoBlockOp()).toBe(true)
      },
    })
    history.applyBlockEdit(edit)
    expect(notices).toBe(2)
    expect(log).toEqual(['绘制 甲', '撤销 修改'])
    expect(history.redoFallback()).toBe(true)
  })

  test('拒绝过期操作不通知、不入栈，且保留已有重做', () => {
    const { history, log, edit } = setup()
    history.applyBlockEdit(edit)
    history.undoBlockOp()
    log.length = 0
    expect(history.applyBlockEdit({ ...edit, redo: () => false })).toBe(false)
    expect(history.undoBlockOp()).toBe(false)
    expect(log).toEqual([])
    expect(history.redoFallback()).toBe(true)
  })

  for (const phase of ['撤销', '重做']) {
    test(phase + '切档快照时同步换文档，不能把旧记录带回新栈', () => {
      let called = 0
      const { history, log } = setup({
        replaceWholeDocument() {
          if (++called === (phase === '撤销' ? 1 : 2)) history.clearUndo()
        },
      })
      history.pushModeSwitchUndo('旧正文')
      expect(history.undoModeSwitch()).toBe(true)
      if (phase === '重做') expect(history.redoFallback()).toBe(true)
      else expect(log).toEqual([])
      expect(history.redoFallback()).toBe(false)
      expect(history.undoModeSwitch()).toBe(false)
    })
  }
})
