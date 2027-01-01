import { expect, test } from 'bun:test'
import { shellPlatformFor } from '../src/shellPlatform.ts'

test('Windows 预览标记优先于宿主的 Mac 标记', () => {
  for (const ua of ['Windows NT 10.0', 'Macintosh Win32', 'Mac Win64']) {
    expect(shellPlatformFor(ua, 'browser')).toBe('windows')
  }
})

test('苹果设备沿用 macOS 版式，未知平台仅在壳内保留自绘窗口控件', () => {
  for (const ua of ['Macintosh', 'iPad', 'iPhone']) {
    expect(shellPlatformFor(ua, 'shell')).toBe('macos')
    expect(shellPlatformFor(ua, 'browser')).toBe('macos')
  }
  expect(shellPlatformFor('Linux', 'browser')).toBe('web')
  expect(shellPlatformFor('', 'shell')).toBe('windows')
})
