import { describe, expect, test } from 'bun:test'
import { DEFAULT_SETTINGS } from '@lector/core'
import { createImageUpload, splitUploadCommand, runImageIngest, type ImageEffects } from '../src/imageUpload.ts'

describe('上传命令', () => {
  test('命令按引号感知拆成可执行 + 前置参数', () => {
    expect(splitUploadCommand('picgo upload')).toEqual({ command: 'picgo', preArgs: ['upload'] })
    expect(splitUploadCommand('"/my tools/picgo.exe" -d -v')).toEqual({
      command: '/my tools/picgo.exe',
      preArgs: ['-d', '-v'],
    })
    expect(splitUploadCommand('')).toEqual({ command: '', preArgs: [] })
    expect(splitUploadCommand('   ')).toEqual({ command: '', preArgs: [] })
  })

  test('手动上传固定参数和超时，不受自动上传开关影响', async () => {
    const calls: Array<[string, string[], string, number]> = []
    const settings = { ...DEFAULT_SETTINGS, imageCommand: '"/my tool" upload', imageUploadAuto: false,
      imageCommandArgs: ['--bucket', 'a b'], imageCommandTimeoutMs: 12000 }
    const { upload } = createImageUpload(settings, async (...args) => {
      calls.push(args)
      return { ok: true, url: 'https://host/image.png' }
    })
    expect((await upload(null)).url).toBeNull()
    expect(await upload('/tmp/a b.png')).toEqual({ url: 'https://host/image.png', error: null })
    expect(calls).toEqual([['/my tool', ['upload', '--bucket', 'a b'], '/tmp/a b.png', 12000]])
  })

  test('缺少命令不能调用壳，非 HTTP 地址不得进入正文', async () => {
    let calls = 0
    const run = async () => {
      calls++
      return { ok: true, url: 'file:///tmp/a.png' }
    }
    expect((await createImageUpload(DEFAULT_SETTINGS, run).upload('/a.png')).url).toBeNull()
    expect(calls).toBe(0)
    const command = createImageUpload({ ...DEFAULT_SETTINGS, imageCommand: 'upload' }, run)
    expect((await command.upload('/a.png')).url).toBeNull()
    expect(calls).toBe(1)
  })
})

describe('插图管线（复制 × 上传）', () => {
  /** 假的外部动作：记录调用顺序，返回可预期的结果。 */
  function fakeEffects(overrides: Partial<ImageEffects> = {}) {
    const calls: string[] = []
    const fx: ImageEffects = {
      copy: async () => {
        calls.push('copy')
        return { relative_path: 'images/a.png', abs_path: '/doc/images/a.png' }
      },
      stage: async () => {
        calls.push('stage')
        return '/tmp/lector-stage/a.png'
      },
      upload: async () => {
        calls.push('upload')
        return { url: 'https://host/a.png', error: null }
      },
      discard: async () => {
        calls.push('discard')
      },
      ...overrides,
    }
    return { fx, calls }
  }

  test('没有上传命令：只落副本，正文写相对路径', async () => {
    const { fx, calls } = fakeEffects()
    const r = await runImageIngest({ copy: true, copyDir: 'images', upload: 'off' }, 'a.png', 'AAA', fx)
    expect(r).toEqual({ src: 'images/a.png', uploaded: false, copied: true, error: null })
    expect(calls).toEqual(['copy'])
  })

  test('手动上传：正文同样先写本地路径（上传是之后从图片菜单做的事）', async () => {
    const { fx, calls } = fakeEffects()
    const r = await runImageIngest({ copy: true, copyDir: '{filename}.assets', upload: 'manual' }, 'a.png', 'AAA', fx)
    expect(r.src).toBe('images/a.png')
    expect(r.uploaded).toBe(false)
    expect(calls).toEqual(['copy'])
  })

  test('复制 + 自动上传成功：副本在，正文换成图床地址', async () => {
    const { fx, calls } = fakeEffects()
    const r = await runImageIngest({ copy: true, copyDir: 'images', upload: 'auto' }, 'a.png', 'AAA', fx)
    expect(r).toEqual({ src: 'https://host/a.png', uploaded: true, copied: true, error: null })
    expect(calls).toEqual(['copy', 'upload'])
  })

  test('复制 + 自动上传失败：正文退回本地副本，原因带回调用方', async () => {
    const { fx, calls } = fakeEffects({
      upload: async () => {
        calls.push('upload')
        return { url: null, error: 'exit code 1' }
      },
    })
    const r = await runImageIngest({ copy: true, copyDir: 'images', upload: 'auto' }, 'a.png', 'AAA', fx)
    expect(r).toEqual({ src: 'images/a.png', uploaded: false, copied: true, error: 'exit code 1' })
    expect(calls).toEqual(['copy', 'upload'])
  })

  test('不复制 + 自动上传成功：走临时文件，磁盘上不留副本', async () => {
    const { fx, calls } = fakeEffects()
    const r = await runImageIngest({ copy: false, copyDir: 'images', upload: 'auto' }, 'a.png', 'AAA', fx)
    expect(r).toEqual({ src: 'https://host/a.png', uploaded: true, copied: false, error: null })
    // 上传用临时文件，传完就删——没有 copy
    expect(calls).toEqual(['stage', 'upload', 'discard'])
  })

  test('不复制 + 自动上传失败：补落一份副本兜底（绝不丢图）', async () => {
    const { fx, calls } = fakeEffects({
      upload: async () => {
        calls.push('upload')
        return { url: null, error: 'timed out after 30000ms' }
      },
    })
    const r = await runImageIngest({ copy: false, copyDir: 'images', upload: 'auto' }, 'a.png', 'AAA', fx)
    expect(r).toEqual({ src: 'images/a.png', uploaded: false, copied: true, error: 'timed out after 30000ms' })
    expect(calls).toEqual(['stage', 'upload', 'discard', 'copy'])
  })

  test('壳里没有 stage_image（旧版本）：退回复制 + 上传', async () => {
    const { fx, calls } = fakeEffects({
      stage: async () => {
        calls.push('stage')
        return null
      },
    })
    const r = await runImageIngest({ copy: false, copyDir: 'images', upload: 'auto' }, 'a.png', 'AAA', fx)
    expect(r).toEqual({ src: 'https://host/a.png', uploaded: true, copied: true, error: null })
    expect(calls).toEqual(['stage', 'copy', 'upload'])
  })

  test('上传抛错且清理也失败时仍补落副本，保留上传错误', async () => {
    const { fx, calls } = fakeEffects({
      async upload() { calls.push('upload'); throw new Error('timeout') },
      async discard() { calls.push('discard'); throw new Error('busy') },
    })
    const result = await runImageIngest({ copy: false, copyDir: 'images', upload: 'auto' }, 'a.png', 'AAA', fx)
    expect(result).toEqual({ src: 'images/a.png', uploaded: false, copied: true, error: 'Error: timeout' })
    expect(calls).toEqual(['stage', 'upload', 'discard', 'copy'])
  })

  test('清理失败不覆盖已上传地址，暂存失败退回复制后上传', async () => {
    const plan = { copy: false, copyDir: 'images', upload: 'auto' } as const
    const { fx, calls } = fakeEffects({ async discard() { throw new Error('busy') } })
    expect((await runImageIngest(plan, 'a.png', 'AAA', fx)).src).toBe('https://host/a.png')
    expect(calls).toEqual(['stage', 'upload'])
    fx.stage = async () => { throw new Error('unavailable') }
    expect((await runImageIngest(plan, 'a.png', 'AAA', fx)).copied).toBe(true)
    expect(calls.slice(2)).toEqual(['copy', 'upload'])
  })
})
