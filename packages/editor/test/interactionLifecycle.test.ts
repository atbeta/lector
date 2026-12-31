import { expect, test } from 'bun:test'
import { createInteractionLifetime } from '../src/interactionLifecycle.ts'

test('释放只执行一次，迟到的清理立即执行，释放后不再注册新监听', () => {
  const lifetime = createInteractionLifetime()
  const log: string[] = []
  lifetime.own(() => log.push('first'))
  lifetime.dispose()
  lifetime.dispose()
  lifetime.own(() => log.push('late'))
  lifetime.subscribe(async () => {
    log.push('unexpected')
    return () => {}
  }, () => {})
  expect(lifetime.signal.aborted).toBe(true)
  expect(log).toEqual(['first', 'late'])
})

test('壳事件在注册回执之前可以送达，释放后即使壳仍在投递也不执行', async () => {
  const lifetime = createInteractionLifetime()
  const log: string[] = []
  let emit!: (value: string) => void
  let complete!: (stop: () => void) => void
  lifetime.subscribe<string>(handler => {
    emit = handler
    return new Promise(resolve => { complete = resolve })
  }, value => log.push(value))
  emit('before')
  lifetime.dispose()
  emit('expired')
  complete(() => log.push('off'))
  await Promise.resolve()
  emit('after')
  lifetime.dispose()
  expect(log).toEqual(['before', 'off'])
})

test('独立订阅按各自的回执注销，已登记的监听随释放同步移除', async () => {
  const lifetime = createInteractionLifetime()
  const log: string[] = []
  for (const name of ['hover', 'drop', 'menu']) {
    lifetime.subscribe(async () => () => { log.push(name) }, () => {})
  }
  await Promise.resolve()
  expect(log).toEqual([])
  lifetime.dispose()
  lifetime.dispose()
  expect(log).toEqual(['hover', 'drop', 'menu'])
})
