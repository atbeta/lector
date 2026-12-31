import { bindAppEvents } from './appBindings.ts'
import type { DocumentEditor } from './documentEditor.ts'
import { createDocumentMenus } from './documentMenus.ts'
import type { EditorChrome } from './editorChrome.ts'
import { createFileController } from './fileController.ts'
import { createImageController } from './imageController.ts'
import { bindImageTransfer } from './imageTransfer.ts'
import type { ImageInsertRef } from './imageWriteback.ts'
import type { InteractionScope } from './interactionLifecycle.ts'
import type { createOutline } from './outline.ts'

interface CommandViews {
  chrome: EditorChrome
  outline: Pick<ReturnType<typeof createOutline>, 'toggleOutline'>
}

/** 菜单、快捷键和拖放共用同一窗口的文件与图片控制器。 */
export function mountAppControllers(editor: DocumentEditor, { chrome, outline }: CommandViews, scope: InteractionScope) {
  const files = createFileController({ doc: editor.file, chrome })
  scope.own(files.dispose)
  const images = createImageController({ editor })
  function pick(ref: ImageInsertRef, current: () => boolean) {
    void images.pickAndInsert(ref, () => !scope.signal.aborted && current())
  }
  const insertImageAtCaret = (current: () => boolean) => pick({ type: 'caret' }, current)
  const menus = createDocumentMenus({
    editor, files, insertImageAtCaret,
    imageMenuItems: images.imageMenuItems,
    insertImageAfter: (blockId, current) => pick({ type: 'afterBlock', blockId }, current),
    contentEl: chrome.elements.contentEl,
    exportPdf: chrome.runExportPdf,
  })

  scope.own(bindImageTransfer({
    getBlocks: () => editor.getSession().blocks,
    insertFiles: images.insertFiles,
  }))
  scope.own(bindAppEvents({ editor, files, chrome, outline, menus, insertImageAtCaret }))
  files.bindShellEvents()
  files.bindCloseGuard()
  return { files, mountImageActions: images.mountImageActions }
}
