import type { Env } from '@lector/shell-web'

export type ShellPlatform = 'macos' | 'windows' | 'web'

/** 预览可覆盖 UA，优先尊重 Windows 标记。只有 macOS 壳使用原生红绿灯。 */
export function shellPlatformFor(ua: string, env: Env): ShellPlatform {
  if (/Windows|Win32|Win64/i.test(ua)) return 'windows'
  if (/Mac|iPhone|iPad/i.test(ua)) return 'macos'
  return env === 'shell' ? 'windows' : 'web'
}
