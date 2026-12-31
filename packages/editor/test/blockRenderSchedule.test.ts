import { expect, test } from 'bun:test'
import { createSourceDocument, parseBlocks } from '@lector/core'
import { createBlockRenderSchedule } from '../src/blockRenderSchedule.ts'
import { createDocumentSession } from '../src/documentSession.ts'

/** 由测试控制公式和屏外任务的完成顺序，避免依赖实际帧率。 */
function fixture(deferred = false) {
  const session = createDocumentSession()
  session.source = createSourceDocument('render.md', 'one\n\ntwo', 1)
  session.blocks = parseBlocks(session.source.text)
  const log: string[] = []
  const mounts: Array<{ alive(): boolean; done(): void }> = []
  const warm = Promise.withResolvers<void>()
  let wait = true
  let mounted = true
  const painted = new Set<string>()
  const schedule = createBlockRenderSchedule({
    session,
    cache: painted,
    blocksMounted: () => mounted,
    elements: {
      prepare() { log.push('prepare'); return [] },
      append(_blocks, _fresh, end) { log.push('append:' + end) },
      get: () => undefined,
    },
    html: {
      preRenderMath() {
        log.push('warm')
        if (!wait) return
        wait = false
        return warm.promise
      },
      setLinkDefinitions: () => false,
      addLinkDefinitions: () => true,
    },
    shells: {
      start() { log.push('start') },
      reset() { log.push('reset') },
      deferring: () => deferred,
      drawThisBatch: () => true,
      queue() { throw new Error('不应分派屏外块') },
      paintViewport() { log.push('viewport') },
      mountRest(_desired, alive, done) { mounts.push({ alive, done }) },
    },
    paintBlock(block) {
      log.push('paint:' + block.id)
      painted.add(block.id)
    },
    settleLayout() { log.push('layout') },
  })
  return { session, log, warm, mounts, schedule, painted, detach: () => { mounted = false } }
}

test('小文档晚到的公式任务不能覆盖新绘制或重复恢复解析', async () => {
  const { log, warm, schedule, session } = fixture()
  const old = schedule.render(() => log.push('old'))
  const current = schedule.render(() => log.push('current'))
  await current
  warm.resolve()
  await old
  expect(log).toEqual([
    'start', 'warm', 'start', 'warm', 'prepare',
    ...session.blocks.map(block => 'paint:' + block.id), 'layout', 'current',
  ])
})

test('等待公式时取消或离开块档，不能再挂载 DOM', async () => {
  for (const cancel of [true, false]) {
    const { log, warm, schedule, detach } = fixture()
    const pending = schedule.render(() => log.push('settled'))
    if (cancel) schedule.cancel()
    else detach()
    warm.resolve()
    await pending
    expect(log).toEqual(cancel ? ['start', 'warm', 'reset'] : ['start', 'warm'])
  }
})

test('长文不等待整篇公式，只有当前轮次的占位挂完才恢复解析', async () => {
  const { log, mounts, schedule } = fixture(true)
  await schedule.render(() => log.push('first'))
  expect(log).toEqual(['start', 'prepare', 'viewport', 'layout'])
  await schedule.render(() => log.push('second'))
  expect(mounts[0]!.alive()).toBe(false)
  expect(mounts[1]!.alive()).toBe(true)
  mounts[0]!.done()
  mounts[1]!.done()
  expect(log).not.toContain('first')
  expect(log.at(-1)).toBe('second')
  await schedule.render(() => log.push('cancelled'))
  schedule.cancel()
  expect(mounts[2]!.alive()).toBe(false)
  mounts[2]!.done()
  expect(log.at(-1)).toBe('reset')
})

test('追加定义只补画已挂载的引用块，保留聚焦块和未绘制的屏外块', () => {
  const { log, painted, schedule, session, detach } = fixture(true)
  session.blocks = parseBlocks('[a][k]\n\n[b][k]\n\n[c][k]\n\nplain\n\n[k]: https://example.com')
  const [first, , focused, , offscreen, , plain, , definition] = session.blocks
  session.focusedId = focused!.id
  for (const block of [first!, focused!, plain!]) painted.add(block.id)
  schedule.appendParsed([definition!])
  expect(log).toEqual(['append:9', 'paint:' + definition!.id, 'paint:' + first!.id])
  expect(painted.has(offscreen!.id)).toBe(false)
  detach()
  log.length = 0
  schedule.appendParsed([definition!])
  expect(log).toEqual([])
})
