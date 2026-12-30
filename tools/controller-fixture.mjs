// 由 Playwright 在页面内执行。只替换文件 IO 和外框，保留真实正文与草稿联动。
export async function mountControllers() {
  const { createDocumentEditor } = await import('/src/documentEditor.ts')
  const { createFileController } = await import('/src/fileController.ts')
  const contentEl = document.createElement('div')
  const fileNameEl = document.createElement('div')
  document.body.append(contentEl, fileNameEl)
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
    bindDocument: async () => true,
    recentList: async () => [],
    recentClear: async () => {},
    onOpen: async () => () => {},
    onFileChanged: async () => () => {},
    onCloseRequest: async () => () => {},
    openWithDefault: async () => {},
    revealInFolder: async () => {},
  }
  const editor = createDocumentEditor({ contentEl })
  const files = createFileController({
    doc: editor.file,
    chrome: {
      elements: { contentEl, fileNameEl },
      setDocPresent: present => { fileNameEl.dataset.present = String(present) },
      setDocumentTitle: path => { fileNameEl.textContent = path },
    },
    io,
  })
  window.__it = {
    editor, files, contentEl, fileNameEl, saveCalls, saveQueue, io,
    getViewMode: editor.getViewMode,
    setMode: editor.setViewMode,
  }
}
