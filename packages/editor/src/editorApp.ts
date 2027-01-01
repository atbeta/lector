import { mountAppControllers } from './appControllers.ts'
import { appInfoFor } from './appInfo.ts'
import { mountHeaderScrollState, mountWindowControls } from './chrome.ts'
import { createDocumentEditor } from './documentEditor.ts'
import { bindEditorLocale } from './editorLocale.ts'
import { mountEditorViews } from './editorViews.ts'
import { createInteractionLifetime } from './interactionLifecycle.ts'
import { mountLightbox } from './lightbox.ts'
import { bindPreviewSettings } from './previewSettings.ts'
import { mountSelectionBubble } from './selectionBubble.ts'
import { initSettings, notify } from './settings.ts'
import { openStartupDocument } from './startupDocument.ts'
import { mountTip } from './tip.ts'

/** 一个页面对应一个编辑器。进入往返缓存时保留实例，恢复时不会重跑入口。 */
export async function startEditorApp(contentEl: HTMLElement) {
  const lifetime = createInteractionLifetime()
  const { signal, own } = lifetime
  window.addEventListener('pagehide', event => {
    if (!event.persisted) lifetime.dispose()
  }, { signal })

  // 无边框窗口即使设置 IPC 不返回，也必须能关闭、最小化和还原。
  const controls = mountWindowControls()
  own(controls.dispose)

  const editor = createDocumentEditor({ contentEl })
  own(mountHeaderScrollState(editor.activeScroller))
  const { sessionId } = editor.getSession()
  const views = mountEditorViews(editor, contentEl, lifetime)
  const { files, mountImageActions } = mountAppControllers(editor, views, lifetime)
  own(bindPreviewSettings(editor.updatePreviewSettings))
  // 文件菜单同步取应用名称，首次设置通知时就预热设置页共用的缓存。
  own(notify(settings => { void appInfoFor(settings.externalApp) }))

  await initSettings(signal)
  if (signal.aborted) return
  if (editor.getSession().sessionId === sessionId) views.sidebar.refreshDefault()
  own(bindEditorLocale({ ...views, files, relabelWindowControls: controls.relabel }))
  own(mountSelectionBubble())
  own(mountLightbox())
  mountImageActions(signal)
  own(mountTip())
  own(views.bindReading())

  // 快捷键和壳事件可早于设置返回。即使新文档又被关闭，也不能重新打开启动样例。
  await openStartupDocument(files, () => !signal.aborted && editor.getSession().sessionId === sessionId)
}
