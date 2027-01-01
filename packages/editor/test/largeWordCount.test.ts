import { expect, test } from 'bun:test'
import { countLargeWords, createLargeWordCount } from '../src/largeWordCount.ts'

// 第一片在最后一个英文单词中间达到预算。
const prefix = 'a\n'.repeat((1 << 19) - 1)
const text = prefix + 'boundary next'

test('跨片单词不重复计数，首片只排下一步，完成只通知一次', () => {
  const queue: Array<() => void> = []
  const results: number[] = []
  countLargeWords(text, n => results.push(n), run => queue.push(run))
  expect(queue).toHaveLength(1)
  queue.shift()!()
  expect(results).toEqual([])
  expect(queue).toHaveLength(1)
  const finish = queue.shift()!
  finish()
  finish()
  expect(results).toEqual([(1 << 19) + 1])
  expect(queue).toHaveLength(0)
})

test('分片间换文档，迟到的旧任务不能改读数或额外通知，重置后同样失效', () => {
  const queue: Array<() => void> = []
  const results: Array<number | null> = []
  const counter = createLargeWordCount(() => results.push(counter.read()), run => queue.push(run))
  counter.start(text)
  queue.shift()!()
  const old = queue.shift()!
  counter.start('a b')
  expect(counter.read()).toBeNull()
  queue.shift()!()
  old()
  expect(counter.read()).toBe(2)
  counter.start('new')
  counter.reset()
  counter.reset()
  queue.shift()!()
  expect(results).toEqual([2])
  expect(counter.read()).toBeNull()
})

test('同步完成回调中启动下一轮，旧任务返回时不覆盖新任务的取消函数', () => {
  const queue: Array<() => void> = []
  const results: Array<number | null> = []
  const counter = createLargeWordCount(() => {
    results.push(counter.read())
    if (results.length === 1) counter.start('queued')
  }, run => {
    if (results.length) queue.push(run)
    else run()
  })
  counter.start('')
  expect(results).toEqual([0])
  counter.reset()
  queue.shift()!()
  expect(counter.read()).toBeNull()
  expect(results).toEqual([0])
})
