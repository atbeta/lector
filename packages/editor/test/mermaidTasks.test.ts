import { expect, test } from 'bun:test'
import { createMermaidTasks } from '../src/mermaidTasks.ts'

test('同一图表由最新请求落笔，旧任务返回不影响新一轮等待', async () => {
  const tasks = createMermaidTasks()
  const chart = {}
  const events: string[] = []
  const record = (message: string) => events.push(message)
  const old = Promise.withResolvers<string>()
  const next = Promise.withResolvers<string>()
  const first = tasks.render(chart, () => old.promise, record, record)
  const idle = tasks.whenIdle().then(() => record('idle'))
  const second = tasks.render(chart, () => next.promise, record, record)
  old.resolve('stale')
  await first
  expect(events).toEqual([])
  next.resolve('current')
  await Promise.all([second, idle])
  expect(events).toEqual(['current', 'idle'])
})

test('删除卡片立即解除等待，晚到的错误不能改写复用的目标', async () => {
  const tasks = createMermaidTasks()
  const chart = {}
  const events: string[] = []
  const record = (message: string) => events.push(message)
  const first = Promise.withResolvers<string>()
  const old = tasks.render(chart, () => first.promise, record, record)
  const idle = tasks.whenIdle()
  expect(tasks.cancel(chart)).toBe(true)
  expect(tasks.cancel(chart)).toBe(false)
  await idle
  await tasks.render(chart, async () => 'new', record, record)
  first.reject(new Error('old'))
  await old
  expect(events).toEqual(['new'])
})

test('只等待当前编辑器中的卡片，失败也释放所有布局等待者', async () => {
  const current = createMermaidTasks()
  const other = createMermaidTasks()
  const delayed = Promise.withResolvers<string>()
  const events: string[] = []
  const record = (message: string) => events.push(message)
  const first = current.render({}, () => delayed.promise, record, record)
  const second = current.render({}, async () => 'ok', record, record)
  const waitA = current.whenIdle().then(() => record('a'))
  const waitB = current.whenIdle().then(() => record('b'))
  await second
  await other.whenIdle()
  expect(events).toEqual(['ok'])
  delayed.reject(new Error('bad syntax'))
  await Promise.all([first, waitA, waitB])
  expect(events).toEqual(['ok', 'bad syntax', 'a', 'b'])
})

test('写入结果时触发下一次绘制，不会被上一轮的清理误取消', async () => {
  const tasks = createMermaidTasks()
  const target = {}
  const events: string[] = []
  const record = (message: string) => events.push(message)
  const nested = Promise.withResolvers<string>()
  await tasks.render(target, async () => 'first', svg => {
    record(svg)
    void tasks.render(target, () => nested.promise, record, record)
  }, record)
  const idle = tasks.whenIdle().then(() => record('idle'))
  await Promise.resolve()
  expect(events).toEqual(['first'])
  nested.resolve('second')
  await idle
  expect(events).toEqual(['first', 'second', 'idle'])
})
