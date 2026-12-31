import { describe, expect, test } from 'bun:test'
import { DEFAULT_SETTINGS } from '@lector/core'
import { createImagePersistence, imageDedupKey, type ImageStorageIO } from '../src/imagePersistence.ts'

const doc = { sessionId: 1, path: '/doc/My Notes.md', current: () => true }
const auto = { ...DEFAULT_SETTINGS, imageCommand: 'upload', imageUploadAuto: true, imageCopy: false }
const file = new File(['abc'], 'a.png')

function fixture(overrides: Partial<ImageStorageIO> = {}) {
  const calls: string[] = []
  const storage = createImagePersistence({
    detectEnv: () => 'shell',
    async saveImage(path, name, data, dir) {
      calls.push([path, dir, name, data].join('|'))
      return { relative_path: dir + '/' + name, abs_path: '/doc/images/' + name }
    },
    async stageImage() { calls.push('stage'); return '/tmp/a.png' },
    async discardStagedImage(path) { calls.push('discard ' + path) },
    async runImageCommand(command, args, path) {
      calls.push([command, ...args, path].join(' '))
      return { ok: true, url: 'https://host/a.png' }
    },
    ...overrides,
  })
  return { calls, storage }
}

describe('图片持久化', () => {
  test('去重键带上管线：同一张图换了走法要重新走一遍', () => {
    const hash = 'abc123'
    const local = imageDedupKey(hash, { copy: true, copyDir: 'images', upload: 'manual' })
    // 换目录 / 改成自动上传 / 不再复制——结果都不同，不能互相复用
    expect(imageDedupKey(hash, { copy: true, copyDir: 'shots', upload: 'manual' })).not.toBe(local)
    expect(imageDedupKey(hash, { copy: true, copyDir: 'images', upload: 'auto' })).not.toBe(local)
    expect(imageDedupKey(hash, { copy: false, copyDir: 'images', upload: 'auto' })).not.toBe(local)
    // 同一管线仍然复用同一个键
    expect(imageDedupKey(hash, { copy: true, copyDir: 'images', upload: 'manual' })).toBe(local)
  })

  test('并发保存和后续重复粘贴共用同一任务，另一编辑器独立落盘', async () => {
    const a = fixture()
    const b = fixture()
    const settings = { ...DEFAULT_SETTINGS, imageCopyDir: '{filename}.assets' }
    const save = () => a.storage.capture(doc, settings).save(file.name, file)
    const results = await Promise.all([save(), save()])
    expect(results[0]).toEqual(results[1])
    expect((await save())?.src).toBe('My Notes.assets/a.png')
    await b.storage.capture(doc, settings).save(file.name, file)
    expect(a.calls).toEqual(['/doc/My Notes.md|My Notes.assets|a.png|YWJj'])
    expect(b.calls).toEqual(a.calls)
  })

  test('同一会话另存为后必须按新目录和新文档名保存', async () => {
    const { calls, storage } = fixture()
    const settings = { ...DEFAULT_SETTINGS, imageCopyDir: '{filename}.assets' }
    await storage.capture(doc, settings).save(file.name, file)
    await storage.capture({ ...doc, path: 'D:\\out\\B.md' }, settings).save(file.name, file)
    expect(calls).toEqual(['/doc/My Notes.md|My Notes.assets|a.png|YWJj', 'D:\\out\\B.md|B.assets|a.png|YWJj'])
  })

  test('自动上传按发起时的命令和参数执行，改设置后同一张图可重新上传', async () => {
    const { calls, storage } = fixture()
    const settings = { ...auto, imageCommandArgs: ['first'] }
    const before = storage.capture(doc, settings)
    settings.imageCommandArgs[0] = 'second'
    await before.save(file.name, file)
    await storage.capture(doc, settings).save(file.name, file)
    await storage.capture(doc, { ...settings, imageCommand: 'other' }).save(file.name, file)
    expect(calls).toEqual([
      'stage', 'upload first /tmp/a.png', 'discard /tmp/a.png',
      'stage', 'upload second /tmp/a.png', 'discard /tmp/a.png',
      'stage', 'other second /tmp/a.png', 'discard /tmp/a.png',
    ])
  })

  test('上传失败保留副本，下次同图重试成功后复用地址', async () => {
    let attempts = 0
    const { storage, calls } = fixture({
      async runImageCommand() {
        if (++attempts === 1) throw new Error('timeout')
        return { ok: true, url: 'https://host/a.png' }
      },
    })
    const request = storage.capture(doc, auto)
    expect((await request.save(file.name, file))?.src).toBe('images/a.png')
    expect((await request.save(file.name, file))?.src).toBe('https://host/a.png')
    await request.save(file.name, file)
    expect(attempts).toBe(2)
    expect(calls).toEqual(['stage', 'discard /tmp/a.png', '/doc/My Notes.md|images|a.png|YWJj',
      'stage', 'discard /tmp/a.png'])
  })

  test('暂存期间重开文档，只清理旧临时文件，不启动上传或补写副本', async () => {
    let active = true
    const { storage, calls } = fixture({
      async stageImage() { active = false; return '/tmp/old.png' },
    })
    const request = storage.capture({ ...doc, current: () => active }, auto)
    expect(await request.save(file.name, file)).toBeNull()
    expect(calls).toEqual(['discard /tmp/old.png'])
  })

  test('写盘失败不缓存异常，旧会话的迟到结果也不覆盖新缓存', async () => {
    const pending = Promise.withResolvers<void>()
    const started = Promise.withResolvers<void>()
    let attempt = 0
    const { storage } = fixture({
      async saveImage() {
        const n = ++attempt
        if (n === 1) {
          started.resolve()
          await pending.promise
        } else if (n === 2) throw new Error('write failed')
        return { relative_path: n + '.png', abs_path: null }
      },
    })
    const old = storage.capture(doc, DEFAULT_SETTINGS).save(file.name, file)
    await started.promise
    const next = storage.capture({ ...doc, sessionId: 2 }, DEFAULT_SETTINGS)
    await expect(next.save(file.name, file)).rejects.toThrow('write failed')
    expect((await next.save(file.name, file))?.src).toBe('3.png')
    pending.resolve()
    await old
    expect((await next.save(file.name, file))?.src).toBe('3.png')
    expect(attempt).toBe(3)
  })
})
