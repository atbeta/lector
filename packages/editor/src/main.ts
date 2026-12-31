import { detectEnv, shellAssetResolver, notifyWebviewReady } from '@lector/shell-web'
import { setAssetResolver } from './asset.ts'
import { initSettings, notify as notifySettings, getSettings } from './settings.ts'
import { bindPreviewSettings } from './previewSettings.ts'
import { createSidebar } from './sidebar.ts'
import { createOutline } from './outline.ts'
import { createReadingPositionController } from './readingPositionController.ts'
import { createDocumentEditor } from './documentEditor.ts'
import { createEditorChrome } from './editorChrome.ts'
import { createFileController, type FileController } from './fileController.ts'
import { createImageController } from './imageController.ts'
import { createDocumentMenus } from './documentMenus.ts'
import { bindImageTransfer } from './imageTransfer.ts'
import { bindAppEvents, bindReadingEvents } from './appBindings.ts'
import { createInteractionLifetime } from './interactionLifecycle.ts'
import { openStartupDocument } from './startupDocument.ts'
import { mountSelectionBubble } from './selectionBubble.ts'
import { mountLightbox } from './lightbox.ts'
import { mountTip } from './tip.ts'
import { appInfoFor } from './appInfo.ts'
import { installGlobalErrorReporting } from './errorReporting.ts'
import { mountWindowControls, mountHeaderScrollState } from './chrome.ts'
import { applyLanguage, t } from './i18n.ts'
import { setWindowDirty } from './windowTitle.ts'
import { reopenSettingsModal } from './settingsModal.ts'
import '@fontsource-variable/inter'
import '@fontsource-variable/jetbrains-mono'
import '@fontsource-variable/source-serif-4'
import './styles/app.css'

// 模块加载即通知壳：此刻 WebView2 必然已可见且完成置顶，壳的 snap 覆盖层
// 借此重新提顶（建窗时 install 的那次会被 WebView2 的置顶竞态压回去）。
void notifyWebviewReady()

// 全局错误兜底要最早挂上：后面这些控制器构造期一旦抛异常，也得有人接住并落日志。
installGlobalErrorReporting()

// 编辑器先独立创建。顶栏、大纲和阅读位置在构造期间就可以读取它。
const lifetime = createInteractionLifetime()
const contentEl = document.getElementById('content')!
const editor = createDocumentEditor({ contentEl })
const chrome = createEditorChrome({
  contentEl,
  getSession: editor.getSession,
  isLarge: editor.isLarge,
  getLargeInfo: editor.getLargeInfo,
  defocus: editor.defocus,
  getViewMode: editor.getViewMode,
  setViewMode: editor.setViewMode,
  sourcePlainText: editor.sourcePlainText,
})

// 侧栏 = 当前文档的目录；宽窗停靠，紧凑窗口自动收起，恢复宽度后还原。
const sidebar = createSidebar({
  onToggle: (open) => {
    chrome.elements.outlineBtn.classList.toggle('active', open)
    chrome.elements.outlineBtn.setAttribute('aria-pressed', String(open))
  },
})

const outline = createOutline({
  sidebar,
  contentEl,
  getBlocks: () => editor.getSession().blocks,
  getBlockElement: editor.getBlockElement,
  isLargeDocument: editor.isLarge,
  isSourceDocument: editor.isSourceMode,
})

const positions = createReadingPositionController({
  getPath: () => editor.getSession().source?.path,
  getScroller: editor.activeScroller,
  onRestore: outline.updateActiveHeading,
})
lifetime.own(positions.dispose)

// 视图全部就绪后接收更新，首次打开文档前完成订阅。
lifetime.own(editor.subscribeView({
  onModeChange: chrome.applyModeUI,
  refreshOutline: outline.refresh,
  onDirty: () => {
    // 保存按钮跟着脏状态亮/灭（见 refreshSaveButton）
    chrome.refreshSaveButton()
    chrome.scheduleRenderStatus()
    // 脏指示同步到 document.title 与原生标题（macOS 红点 / Windows 前缀；内部有去重）
    setWindowDirty(editor.getSession().dirty)
  },
  resetOutline: outline.reset,
  renderOutline: () => {
    if (sidebar.isOpen()) outline.renderOutline()
  },
  restoreReadingPosition: positions.restoreReadingPosition,
  scheduleRecordPosition: positions.scheduleRecordPosition,
  onStatus: chrome.renderStatus,
}))

const files: FileController = createFileController({ doc: editor.file, chrome })
const images = createImageController({ editor })
const menus = createDocumentMenus({
  editor,
  files,
  imageMenuItems: images.imageMenuItems,
  insertImageAfter: (blockId, current) => void images.pickAndInsert({ type: 'afterBlock', blockId }, current),
  insertImageAtCaret: current => void images.pickAndInsert({ type: 'caret' }, current),
  contentEl,
  // 导出 PDF 实现在 editorChrome，菜单只负责把它挂进「更多文件操作」
  exportPdf: () => chrome.runExportPdf(),
})

// ── 运行中切换界面语言 ──
// 设置面板改「语言」后即时生效：重标所有把文案烘进 DOM 的地方。
// 不在其列的都是「每次打开重建」的（右键菜单、查找栏、快捷键面板、设置面板、
// 选中气泡、外观浮层）——下次打开自然拿到新语言，不用重画。
// 原生菜单在壳启动时建，跟不上这次切换，设置项的 hint 里已说明要重启。
let disposeWindowControls: (() => void) | null = null
let disposeLightbox: (() => void) | null = null

function applyLocaleToUi(): void {
  applyLanguage(getSettings().language)
  // 设置面板若正开着（语言就是在这里改的），关掉重开——它的所有行都是构建期
  // 烘的文案，逐行重标不如重建；lastSection 记住了当前分区，重开落回原处。
  const settingsWasOpen = Boolean(document.querySelector('.settings-card'))
  if (settingsWasOpen) reopenSettingsModal()
  // 顶栏：按钮 aria/tip + 模式分段 + 状态行（relabel 内部的 applyModeUI 会刷状态行）
  chrome.relabel()
  // 侧栏的 aria-label 在建栏时烘入（sidebar.ts）
  document.getElementById('sidebar')?.setAttribute('aria-label', t('outlineTitle'))
  // 空态文案（tagline / 最近打开）整屏都是字，必须重画；有文档时刷大纲（「暂无标题」）
  if (document.documentElement.classList.contains('no-doc')) files.renderEmptyState()
  else if (sidebar.isOpen()) outline.renderOutline()
  // 灯箱与 Windows 窗口控件是构建期烘文案的常驻 DOM：拆掉重建
  disposeLightbox?.()
  disposeLightbox = mountLightbox()
  disposeWindowControls?.()
  disposeWindowControls = mountWindowControls()
}

// 初始化：壳环境注入资源解析器 + 绑定事件
chrome.init()
lifetime.own(bindImageTransfer({
  getBlocks: () => editor.getSession().blocks,
  insertFiles: images.insertFiles,
}))
lifetime.own(bindAppEvents({
  editor,
  files,
  chrome,
  outline,
  menus,
  insertImageAtCaret: current => void images.pickAndInsert({ type: 'caret' }, current),
}))
if (detectEnv() === 'shell') {
  setAssetResolver(shellAssetResolver)
}
files.bindShellEvents()
files.bindCloseGuard()
lifetime.own(files.dispose)
lifetime.own(() => {
  disposeWindowControls?.()
  disposeLightbox?.()
})
window.addEventListener('pagehide', event => {
  // 进入往返缓存的页面会原样恢复，不会重新执行入口。
  if (!event.persisted) lifetime.dispose()
}, { signal: lifetime.signal })

lifetime.own(bindPreviewSettings(editor.updatePreviewSettings))

// 外部应用的真名（exe 产品名）：文件菜单标签是同步渲染的，等不到异步结果，
// 所以设置一落地/一变就先把当前应用查好（带缓存，重复调用只是一次查表）。
// 查到的真名与设置页共用同一份缓存，两处显示因此一致（NoteFast 而非 notefast）。
lifetime.own(notifySettings((s) => {
  void appInfoFor(s.externalApp)
}))

void (async () => {
  // 窗口外框（无标题栏）：平台判定 + Windows 自绘控件 + 顶栏滚动分隔。
  // 放在最前、且不依赖设置：壳的这三个键是"应用还能用"的最低保证，
  // 排在 await initSettings()（一次 IPC）之后，一旦那次 IPC 不落地，控件就永远挂不上。
  // 浏览器预览也会走这里，按 UA 预演对应平台的版式。
  disposeWindowControls = mountWindowControls()
  lifetime.own(mountHeaderScrollState())
  await initSettings()
  if (lifetime.signal.aborted) return
  // 语言切换即时生效：基线是启动语言（壳注入/系统探测已在 i18n 模块顶定好），
  // 只在设置值变化时重标，避免 initSettings 的首次通知白跑一次。
  let appliedLanguage = getSettings().language
  lifetime.own(notifySettings((s) => {
    if (s.language === appliedLanguage) return
    appliedLanguage = s.language
    applyLocaleToUi()
  }))
  // 大纲的折叠偏好（localStorage）要在第一次 renderOutline 之前读进来
  outline.readCollapsedPref()
  lifetime.own(mountSelectionBubble())
  disposeLightbox = mountLightbox()
  // 正文图片：点击弹动作菜单（查看原图 / 编辑源码 / 复制路径 / 图床…）
  images.mountImageActions(lifetime.signal)
  lifetime.own(mountTip())
  lifetime.own(bindReadingEvents({
    contentEl,
    sidebar,
    outline,
    positions,
    renderStatus: chrome.renderStatus,
    getScroller: editor.activeScroller,
  }))
  await openStartupDocument(files)
})()
