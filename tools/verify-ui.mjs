// 渲染层验证的统一入口：起 vite → 依次跑验证脚本 → 汇总。
//
// 为什么要一个入口：AGENTS 里写的是「先启动 Vite（端口 5199），再运行
// node tools/refactor-verify.mjs」，三步手工动作的结果就是没人跑。一条命令才有人跑。
//
//   node tools/verify-ui.mjs              # 自动起 vite、自动找浏览器
//   node tools/verify-ui.mjs --strict     # 没浏览器 / 跳过 → 失败
//   node tools/verify-ui.mjs --session-only # 只跑文档生命周期回归
//   node tools/verify-ui.mjs --ci          # 跑启动、文档生命周期、交互和预览回归
//   node tools/verify-ui.mjs --no-serve   # 复用已在跑的 server（不起）
//   LECTOR_VERIFY_PORT=5199 node tools/verify-ui.mjs
//
// 没浏览器时**不算失败**：服务器上本来就没有。会打印 SKIP 并以 0 退出。
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { setTimeout as sleep } from 'node:timers/promises'
import { resolveBrowser, printSkip } from './browser.mjs'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const args = process.argv.slice(2)
const strict = args.includes('--strict')
const noServe = args.includes('--no-serve')
const urlArg = args.find((a) => !a.startsWith('-'))
const PORT = Number(process.env.LECTOR_VERIFY_PORT ?? 5199)
const TARGET = urlArg ?? `http://localhost:${PORT}/`
const CI_SCRIPTS = new Set([
  'startup-verify', 'session-verify', 'bindings-verify', 'editor-chrome-verify', 'settings-verify', 'preview-verify',
  'block-renderer-verify', 'code-preview-verify', 'cm-verify', 'outline-verify', 'zoom-verify', 'sidebar-verify',
  'window-chrome-verify', 'controls-verify', 'large-document-verify', 'find-verify', 'source-document-verify',
  'document-surface-verify',
])

/** 顺序有意义：ui-verify 最全，挂在最前面，挂了也好先看见。 */
const SCRIPTS = [
  ['ui-verify', 'tools/ui-verify.mjs'],
  ['outline-image-verify', 'tools/outline-image-verify.mjs'],
  ['statusbar-verify', 'tools/statusbar-verify.mjs'],
  ['soft-break-verify', 'tools/soft-break-verify.mjs'],
  ['refactor-verify', 'tools/refactor-verify.mjs'],
  ['startup-verify', 'tools/startup-verify.mjs'],
  ['session-verify', 'tools/session-verify.mjs'],
  ['bindings-verify', 'tools/bindings-verify.mjs'],
  ['editor-chrome-verify', 'tools/editor-chrome-verify.mjs'],
  ['settings-verify', 'tools/settings-verify.mjs'],
  ['preview-verify', 'tools/preview-verify.mjs'],
  ['block-renderer-verify', 'tools/block-renderer-verify.mjs'],
  ['code-preview-verify', 'tools/code-preview-verify.mjs'],
  ['cm-verify', 'tools/cm-verify.mjs'],
  ['outline-verify', 'tools/outline-verify.mjs'],
  ['zoom-verify', 'tools/zoom-verify.mjs'],
  ['sidebar-verify', 'tools/sidebar-verify.mjs'],
  ['window-chrome-verify', 'tools/window-chrome-verify.mjs'],
  ['controls-verify', 'tools/controls-verify.mjs'],
  ['large-document-verify', 'tools/large-document-verify.mjs'],
  ['find-verify', 'tools/find-verify.mjs'],
  ['source-document-verify', 'tools/source-document-verify.mjs'],
  ['document-surface-verify', 'tools/document-surface-verify.mjs'],
  ['block-indicator-verify', 'tools/block-indicator-verify.mjs'],
  ['source-dirty-verify', 'tools/source-dirty-verify.mjs'],
  ['source-parse-verify', 'tools/source-parse-verify.mjs'],
  ['redo-verify', 'tools/redo-verify.mjs'],
  ['undo-focus-verify', 'tools/undo-focus-verify.mjs'],
]

/** 只探测一个 host 是不够的：vite 8 默认只绑 IPv6（::1），而 Node 的 fetch 可能
 *  把 localhost 解析到 IPv4（127.0.0.1）。两种 loopback 都试，任一响应即算就绪。
 *
 *  成因（实测锤了）：这个环境里 vite 只绑 IPv6（::1），而 Node 的 fetch 对
 *  localhost 走 Happy Eyeballs、先试 IPv4 → ECONNREFUSED 且不回退，于是 server
 *  早起来了、这里却白等满 60 秒。三种写法都试，任一响应即算就绪。
 *  （候选地址必须**手工拼字符串**：URL API 会静默忽略裸的 '::1'，
 *   用 hostname setter 造出来的候选与原地址一模一样，等于没试。）*/
async function isUp(url) {
  const candidates = [url]
  try {
    const { port } = new URL(url)
    candidates.push(`http://[::1]:${port}/`, `http://127.0.0.1:${port}/`)
  } catch {
    // url 不合法就只试原样
  }
  for (const candidate of candidates) {
    try {
      const res = await fetch(candidate, { signal: AbortSignal.timeout(1500) })
      if (res.ok || res.status === 404) return true // 404 也算「server 在」
    } catch {
      // 换下一个形态再试
    }
  }
  return false
}

async function waitUp(url, ms) {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    if (await isUp(url)) return true
    await sleep(400)
  }
  return false
}

/** 起 vite（把 server 的启动噪声收进一个前缀，别和验证输出混在一起）。 */
function startServer() {
  const child = spawn('bun', ['run', 'dev', '--', '--port', String(PORT), '--strictPort'], {
    cwd: `${ROOT}packages/editor`,
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: process.platform !== 'win32', // POSIX 上开进程组，收尾能整组杀
  })
  const relay = (buf) => {
    for (const line of String(buf).split('\n')) {
      if (line.trim()) console.log(`  [vite] ${line.replace(/\u001b\[[0-9;]*m/g, '').trim()}`)
    }
  }
  child.stdout.on('data', relay)
  child.stderr.on('data', relay)
  return child
}

function stopServer(child) {
  if (!child || child.exitCode !== null) return
  if (process.platform === 'win32') {
    // bun 下面还挂着一层 vite，要连子树一起收
    spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' })
  } else {
    try {
      process.kill(-child.pid, 'SIGTERM')
    } catch {
      child.kill('SIGTERM')
    }
  }
}

/** 跑一个验证脚本：输出实时透传，同时判断它是「通过」还是「跳过」。 */
function runScript(name, file) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [file, TARGET], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] })
    let skipped = false
    const relay = (buf) => {
      const text = String(buf)
      if (/^SKIP\b/m.test(text)) skipped = true
      process.stdout.write(text)
    }
    child.stdout.on('data', relay)
    child.stderr.on('data', relay)
    child.on('close', (code) => resolve({ name, code: code ?? 1, skipped }))
  })
}

// ── 主流程 ──

const { exe, why } = resolveBrowser()
if (!exe) {
  printSkip('渲染层验证')
  if (strict) {
    console.log('  （--strict：把跳过当作失败）')
    process.exit(1)
  }
  process.exit(0)
}

let server = null
let results = []
try {
  if (await isUp(TARGET)) {
    console.log(`[verify-ui] 复用已在运行的 ${TARGET}`)
  } else if (noServe) {
    console.error(`[verify-ui] ${TARGET} 没有在跑，而 --no-serve 要求复用。先起 vite：`)
    console.error(`  cd packages/editor && bun run dev -- --port ${PORT}`)
    process.exit(1)
  } else {
    console.log(`[verify-ui] 起 vite（端口 ${PORT}）…`)
    server = startServer()
    if (!(await waitUp(TARGET, 60_000))) {
      console.error(`[verify-ui] vite 在 60s 内没有就绪（${TARGET}）`)
      process.exit(1)
    }
  }

  console.log(`[verify-ui] 浏览器：${exe}（${why}）`)
  for (const [name, file] of SCRIPTS) {
    if (args.includes('--session-only') && name !== 'session-verify') continue
    if (args.includes('--ci') && !CI_SCRIPTS.has(name)) continue
    console.log(`\n──────── ${name} ────────`)
    results.push(await runScript(name, file))
  }
} finally {
  stopServer(server)
}

// ── 汇总 ──

console.log('\n──────── 汇总 ────────')
const failed = results.filter((r) => r.code !== 0)
const skipped = results.filter((r) => r.code === 0 && r.skipped)
for (const r of results) {
  const state = r.code !== 0 ? 'FAIL' : r.skipped ? 'SKIP' : 'PASS'
  console.log(`  ${state}  ${r.name}`)
}
if (failed.length) {
  console.error(`\n${failed.length} 个脚本失败：${failed.map((r) => r.name).join(', ')}`)
  process.exit(1)
}
if (skipped.length) {
  console.log(`\n${skipped.length} 个脚本跳过（没有浏览器）。它们在服务器上是正常情况。`)
  process.exit(strict ? 1 : 0)
}
console.log('\n全部通过。')
