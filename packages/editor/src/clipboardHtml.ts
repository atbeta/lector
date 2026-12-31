/**
 * 把预览块序列化成适合放进剪贴板的 HTML 片段。
 *
 * 软换行在预览 DOM 里是 text 里的字面 `\n`，只有挂上本应用的
 * `white-space: pre-line` 才显示成换行；直接 `innerHTML` 带到别的应用会折成空格。
 * 这里把「当前计算样式为 pre-line」的文本节点里的换行显式换成 `<br />`，
 * 复制件脱离样式表也能保住行结构。阅读开关关闭时计算样式回到 normal，就原样
 * 保留 `\n`（与屏幕上合并的样子一致）；`<pre>` 的计算样式是 pre，不会被误换。
 */
export function htmlForClipboard(root: Element): string {
  const clone = root.cloneNode(true) as Element
  const doc = root.ownerDocument
  const liveWalker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  const cloneWalker = doc.createTreeWalker(clone, NodeFilter.SHOW_TEXT)
  let copy = cloneWalker.nextNode() as Text | null
  for (let live = liveWalker.nextNode(); live && copy; live = liveWalker.nextNode()) {
    // 先定位下一个副本节点，再替换当前节点，避免遍历到新插入的文字。
    const text = copy
    copy = cloneWalker.nextNode() as Text | null
    const parent = live.parentElement
    if (!live.nodeValue?.includes('\n') || !parent) continue
    if (doc.defaultView?.getComputedStyle(parent).whiteSpace !== 'pre-line') continue
    const frag = doc.createDocumentFragment()
    live.nodeValue.split('\n').forEach((part, j) => {
      if (j > 0) frag.appendChild(doc.createElement('br'))
      frag.appendChild(doc.createTextNode(part))
    })
    text.replaceWith(frag)
  }
  return clone.innerHTML
}
