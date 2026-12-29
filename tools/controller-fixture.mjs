// 由 Playwright 在页面内执行。只替换文件 IO 和外框，保留真实正文与草稿联动。
export async function mountControllers() {
  const { createDocumentEditor } = await import('/src/documentEditor.ts')
  const { createFileController } = await import('/src/fileController.ts')
  const contentEl = document.createElement('div')
  const fileNameEl = document.createElement('div')
  document.body.append(contentEl, fileNameEl)
  let viewMode = 'read'
  const saveCalls = []
  const saveQueue = []
  const io = {
    detectEnv: () => 'browser',
    pickAndRead: async () => null,
    pickSavePath: async () => null,
    read: async () => {
      throw new Error('no io')
    },
    save: async (path, text, mtimeMs, force) => {
      saveCalls.push({ path, text, mtimeMs, force })
      return saveQueue.length ? saveQueue.shift() : { ok: true, current_mtime_ms: 9 }
    },
    watch: async () => {},
    bindDocument: async () => {},
    recentList: async () => [],
    recentClear: async () => {},
    onOpen: async () => () => {},
    onFileChanged: async () => () => {},
    onCloseRequest: async () => () => {},
    openWithDefault: async () => {},
    revealInFolder: async () => {},
  }
  const editor = createDocumentEditor({
    contentEl,
    getViewMode: () => viewMode,
    setViewMode: (m) => {
      viewMode = m
    },
    forceSourceMode: () => {
      viewMode = 'source'
    },
    setDocumentTitle: () => {},
    setDocPresent: () => {},
    beforeDirty: () => {},
    onDirty: () => {}, // 仅外框刷新，真实草稿订阅由文件控制器装配
    resetOutline: () => {},
    renderOutline: () => {},
    restoreReadingPosition: () => {},
    scheduleRecordPosition: () => {},
  })
  const files = createFileController({
    editor,
    chrome: { elements: { contentEl, fileNameEl }, setDocPresent: () => {}, renderStatus: () => {} },
    io,
  })
  window.__it = {
    editor, files, contentEl, saveCalls, saveQueue, io,
    getViewMode: () => viewMode,
    setMode: async mode => {
      viewMode = mode
      await editor.render()
    },
  }
}
