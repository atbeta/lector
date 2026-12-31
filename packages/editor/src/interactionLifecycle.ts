type Dispose = () => void

/** 子模块只能登记清理和观察取消，页面所有者才可以结束整个窗口的交互。 */
export type InteractionScope = Pick<ReturnType<typeof createInteractionLifetime>, 'own' | 'signal'>

/** DOM 用 signal 注销。观察器、设置订阅和迟到的壳退订函数也跟随同一次释放。 */
export function createInteractionLifetime() {
  const controller = new AbortController()
  const { signal } = controller

  function own(stop: Dispose) {
    if (signal.aborted) stop()
    else signal.addEventListener('abort', () => stop(), { once: true })
  }

  function subscribe<T>(listen: (handle: (value: T) => void) => Promise<Dispose>, handle: (value: T) => void) {
    if (signal.aborted) return
    void listen(value => {
      if (!signal.aborted) handle(value)
    }).then(own).catch(error => console.error('[lector] interaction subscription', error))
  }

  return { signal, own, subscribe, dispose: () => controller.abort() }
}

/** 每组监听在同一正文容器上只有一个所有者。重新挂载先释放旧绑定，不影响其他容器。 */
export function createBindingGroup() {
  const active = new WeakMap<HTMLElement, Dispose>()
  return (root: HTMLElement) => {
    active.get(root)?.()
    const lifetime = createInteractionLifetime()
    active.set(root, lifetime.dispose)
    lifetime.own(() => active.delete(root))
    return lifetime
  }
}
