// 窗口外框入口。平台决定版式，运行环境决定能否发出原生窗口命令。
import { bindWindowControls, detectEnv, onMaximizeHover } from '@lector/shell-web'
import { createBindingGroup } from './interactionLifecycle.ts'
import { shellPlatformFor, type ShellPlatform } from './shellPlatform.ts'
import { mountWindowsButtons } from './windowControls.ts'

export type { ShellPlatform }
export { mountHeaderScrollState } from './headerScroll.ts'
export { mountTitlebarInset, syncTitlebarInset } from './titlebarInset.ts'

const startBinding = createBindingGroup()
const shell = { detectEnv, bindWindowControls, onMaximizeHover }

export function detectShellPlatform(env = detectEnv()): ShellPlatform {
  return shellPlatformFor(typeof navigator === 'undefined' ? '' : navigator.userAgent, env)
}

export function mountWindowControls(bridge = shell) {
  const root = document.documentElement
  const lifetime = startBinding(root)
  const previous = root.dataset.shell
  const env = bridge.detectEnv()
  const platform = detectShellPlatform(env)
  root.dataset.shell = platform
  lifetime.own(() => {
    if (previous === undefined) root.removeAttribute('data-shell')
    else root.dataset.shell = previous
  })
  const host = document.querySelector<HTMLElement>('.window-controls')
  const relabel = host && platform === 'windows'
    ? mountWindowsButtons(host, env === 'browser', bridge, lifetime)
    : () => {}
  return { dispose: lifetime.dispose, relabel }
}
