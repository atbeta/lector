import { expect, test } from 'bun:test'
import { createMathPreview } from '../src/mathPreview.ts'

const inline = { type: 'inlineMath', value: 'x' }
const display = { type: 'math', value: 'x' }

test('多根与并发补画复用同一任务，块级与行内分开缓存', async () => {
  const calls: string[] = []
  const math = createMathPreview(async (tex, block) => {
    const result = (block ? 'block:' : 'inline:') + tex
    calls.push(result)
    return result
  })
  const blocks = [{ mdast: [{ type: 'paragraph', children: [inline, inline] }, display] }]
  const warm = math.preRenderMath(blocks)
  const visible = math.preRenderMath([{ mdast: inline }])
  expect(visible).toBeDefined()
  expect(math.read('x', false)).toBeUndefined()
  await Promise.all([warm, visible])
  expect(calls).toEqual(['inline:x', 'block:x'])
  expect(math.read('x', true)?.html).toBe('block:x')
  expect(math.read('x', false)?.html).toBe('inline:x')
  expect(math.preRenderMath(blocks)).toBeUndefined()
})

test('旧文档的异步结果不能覆盖重置后同名公式的缓存', async () => {
  const old = Promise.withResolvers<string>()
  const current = Promise.withResolvers<string>()
  let calls = 0
  const math = createMathPreview(() => ++calls === 1 ? old.promise : current.promise)
  const blocks = [{ mdast: inline }]
  const first = math.preRenderMath(blocks)
  math.clear()
  const second = math.preRenderMath(blocks)
  current.resolve('new')
  await second
  old.resolve('stale')
  await first
  expect(calls).toBe(2)
  expect(math.read('x', false)?.html).toBe('new')
  math.clear()
  expect(math.read('x', false)).toBeUndefined()
})

test('单条公式失败只显示转义原文，其他公式照常完成且补画不重试', async () => {
  const math = createMathPreview(async tex => {
    if (tex === 'x') return 'ok'
    throw new Error('invalid')
  })
  const blocks = [{ mdast: [inline, { ...inline, value: '<a>' }, { ...display, value: '<a>' }] }]
  await math.preRenderMath(blocks)
  expect(math.read('x', false)).toEqual({ html: 'ok', failed: false })
  expect(math.read('<a>', false)?.html).toBe('<span class="math-error-inline">&lt;a&gt;</span>')
  expect(math.read('<a>', true)?.html).toBe('<span class="math-error">&lt;a&gt;</span>')
  expect(math.preRenderMath(blocks)).toBeUndefined()
})

test('空块、代码与疑似货币区间不会调度公式任务', () => {
  const math = createMathPreview()
  const blocks = [{ mdast: null }, { mdast: [{ type: 'code', value: '$x$' }, { ...inline, value: '5 - ' }] }]
  expect(math.preRenderMath(blocks)).toBeUndefined()
})
