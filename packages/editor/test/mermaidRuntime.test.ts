import { describe, expect, test } from 'bun:test'
import { createMermaidQueue } from '../src/mermaidQueue.ts'
import { createMermaidRuntime, nextMermaidId } from '../src/mermaidRuntime.ts'
import { createMermaidSvgCache } from '../src/mermaidSvgCache.ts'
import { buildMermaidTheme } from '../src/mermaidTheme.ts'

describe('Mermaid 运行时', () => {
  const light = buildMermaidTheme('light', 'preview', {})
  const dark = buildMermaidTheme('dark', 'preview', {})
  const file = buildMermaidTheme('light', 'export', {})

  test('懒加载失败可以重试，库只加载一次，同主题不重复初始化', async () => {
    let attempts = 0
    const themes: unknown[] = []
    const prepare = createMermaidRuntime(async () => {
      if (++attempts === 1) throw new Error('offline')
      return {
        initialize: config => themes.push(config.theme),
        render: async () => ({ svg: '' }),
      }
    })
    expect(attempts).toBe(0)
    await expect(prepare(light)).rejects.toThrow('offline')
    const api = await prepare(light)
    expect(await prepare(light)).toBe(api)
    await prepare(dark)
    expect(attempts).toBe(2)
    expect(themes).toEqual(['default', 'dark'])
  })

  test('切换配置途中初始化抛错，回到原主题时须重设全局状态', async () => {
    const themes: unknown[] = []
    const prepare = createMermaidRuntime(async () => ({
      initialize(config) {
        themes.push(config.theme)
        if (config.theme === 'dark') throw new Error('invalid')
      },
      render: async () => ({ svg: '' }),
    }))
    await prepare(light)
    await expect(prepare(dark)).rejects.toThrow('invalid')
    await prepare(light)
    expect(themes).toEqual(['default', 'dark', 'default'])
  })

  test('连续导出都独立初始化，下一次预览恢复默认标签', async () => {
    const labels: unknown[] = []
    const prepare = createMermaidRuntime(async () => ({
      initialize: config => labels.push(config.htmlLabels),
      render: async () => ({ svg: '' }),
    }))
    for (const settings of [light, file, file, light]) await prepare(settings)
    expect(labels).toEqual([undefined, false, false, undefined])
    expect(nextMermaidId()).not.toBe(nextMermaidId())
  })
})

describe('Mermaid 串行队列', () => {
  test('等待当前绘制完成，合并相同预览，导出逐次排队', async () => {
    const enqueue = createMermaidQueue()
    const gate = Promise.withResolvers<string>()
    const log: string[] = []
    const first = enqueue('A', () => {
      log.push('start')
      return gate.promise
    })
    const run = (name: string) => async () => {
      log.push(name)
      return name
    }
    const jobs = [
      first, enqueue(null, run('file1')), enqueue('A', run('duplicate')),
      enqueue(null, run('file2')), enqueue('B', run('other')),
    ]
    await Promise.resolve()
    expect(log).toEqual(['start'])
    gate.resolve('first')
    expect(await Promise.all(jobs)).toEqual(['first', 'file1', 'first', 'file2', 'other'])
    expect(log).toEqual(['start', 'file1', 'file2', 'other'])
    expect(await enqueue('A', run('again'))).toBe('again')
  })

  test('同步异常与异步失败都不阻塞后续任务，失败的键允许重试', async () => {
    const enqueue = createMermaidQueue()
    const broken = enqueue('A', () => { throw new Error('init') })
    const duplicate = enqueue('A', async () => 'stale')
    const failed = enqueue(null, async () => { throw new Error('render') })
    const after = enqueue('B', async () => 'ok')
    const results = await Promise.allSettled([broken, duplicate, failed, after])
    expect(results.map(r => r.status)).toEqual(['rejected', 'rejected', 'rejected', 'fulfilled'])
    expect(await enqueue('A', async () => 'retry')).toBe('retry')
  })
})

describe('Mermaid 预览缓存', () => {
  test('读取刷新使用顺序，超限只淘汰最久未使用项', () => {
    const cache = createMermaidSvgCache(2)
    cache.put('a', 'one')
    cache.put('b', 'two')
    expect(cache.get('a')).toBe('one')
    cache.put('c', 'three')
    expect(cache.get('b')).toBeUndefined()
    expect(cache.get('a')).toBe('one')
    expect(cache.get('c')).toBe('three')
  })

  test('满载时覆盖已有键不误删其他图，清空后不再命中', () => {
    const cache = createMermaidSvgCache(2)
    cache.put('a', 'one')
    cache.put('b', 'two')
    cache.put('b', 'updated')
    expect(cache.get('a')).toBe('one')
    expect(cache.get('b')).toBe('updated')
    cache.clear()
    expect(cache.get('a')).toBeUndefined()
    expect(cache.get('b')).toBeUndefined()
  })
})
