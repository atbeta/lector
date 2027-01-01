export interface ParseClock {
  schedule?(run: () => void, delay: number): () => void
  now?(): number
  yieldDelay(): number
  onStatus(): void
  onOutline(): void
}

function scheduleTimeout(run: () => void, delay: number): () => void {
  const timer = setTimeout(run, delay)
  return () => clearTimeout(timer)
}

const PARSE_SLICE_MS = 12

/** 预算和节流只看时钟。取消函数可能被复用，改用独立编号识别迟到的任务。 */
export function createParseSchedule(host: ParseClock) {
  const { schedule = scheduleTimeout, now = () => performance.now() } = host
  let ticket = 0
  let pending: (() => void) | undefined
  let statusAt = 0
  let outlineAt = 0

  function cancel(): void {
    ticket++
    const stop = pending
    pending = undefined
    stop?.()
  }

  function guard(): () => boolean {
    const id = ticket
    return () => id === ticket
  }

  function enqueue(first: boolean, run: (current: () => boolean, hasTime: () => boolean) => void): void {
    if (pending) return
    ticket++
    const current = guard()
    pending = schedule(() => {
      if (!current() || !pending) return
      pending = undefined
      const started = now()
      run(current, () => now() - started < PARSE_SLICE_MS)
    }, first ? 0 : host.yieldDelay())
  }

  function notify(current: () => boolean): void {
    const time = now()
    if (time - statusAt > 200) {
      statusAt = time
      host.onStatus()
    }
    if (current() && time - outlineAt > 500) {
      outlineAt = time
      host.onOutline()
    }
  }

  function reset(): void {
    cancel()
    statusAt = outlineAt = 0
  }

  return { enqueue, notify, guard, cancel, reset }
}
