import { listImages, replaceImageAlt, replaceImageUrl, type BlockView, type EditorSettings } from '@lector/core'
import type { DocumentEditor } from './documentEditor.ts'
import type { showPrompt } from './dialog.ts'
import { t } from './i18n.ts'
import { imageDestination, imageMarkdown, IMAGE_PENDING_SCHEME, pastedFileName, safeDropName } from './imageInsert.ts'
import { createImagePersistence, type ImageStorageIO } from './imagePersistence.ts'
import { createImageUpload, type ImageIngestResult } from './imageUpload.ts'
import { baseName } from './paths.ts'

export type ImageInsertRef = { type: 'caret' } | { type: 'afterBlock'; blockId: string }
export type ImageIO = ImageStorageIO & Pick<typeof import('@lector/shell-web'), 'pickImageFiles' | 'readBytes'>

interface WritebackDeps {
  editor: Pick<DocumentEditor, 'insertImageMarkdownAtCaret' | 'replaceInDocument'> & {
    file: Pick<DocumentEditor['file'], 'state'>
    operations: Pick<DocumentEditor['operations'], 'editBlock' | 'insertAfterBlock'>
  }
  io: ImageIO
  getSettings(): EditorSettings
  prompt: typeof showPrompt
  notify(message: string): void
}

/** 插入跟踪唯一占位，修改已有图片则核对块原文。切档、输入和普通保存不改变文档身份。 */
export function createImageWriteback({ editor, io, getSettings, prompt, notify }: WritebackDeps) {
  const storage = createImagePersistence(io)

  function binding() {
    const { sessionId, path } = editor.file.state()
    const sameSession = () => editor.file.state().sessionId === sessionId
    function current() {
      const now = editor.file.state()
      return now.sessionId === sessionId && now.path === path
    }
    return { sessionId, path, sameSession, current }
  }

  function begin() {
    const doc = binding()
    return { ...doc, ...storage.capture(doc, getSettings()) }
  }

  type Request = ReturnType<typeof begin>

  function report(result: ImageIngestResult): void {
    if (result.error) notify(t('imageUploadKeptLocal', { path: result.src, error: result.error }))
    else if (!result.copied) notify(t('imageUploadedRemote'))
  }

  function failed(error: unknown): void {
    notify(t('imageFailed') + ' ' + String(error))
  }

  async function insert(request: Request, file: File, name: string | null, ref?: ImageInsertRef | null) {
    if (!name || !request.current()) return
    const problem = request.validate(file)
    if (problem) return notify(t(problem))
    const token = IMAGE_PENDING_SCHEME + 'pending-' + crypto.randomUUID()
    const placeholder = imageMarkdown(token)
    let inserted: string | void = undefined
    if (ref?.type === 'afterBlock') inserted = editor.operations.insertAfterBlock(ref.blockId, placeholder)
    else editor.insertImageMarkdownAtCaret(placeholder)

    try {
      const result = await request.save(name, file)
      if (!request.sameSession()) return
      if (!request.current() || !result) {
        // 同一会话另存为后，旧目录的相对路径无效。只移除这一次的完整占位。
        if (editor.replaceInDocument(placeholder, '') && request.sameSession()) notify(t('imageDocChanged'))
        return
      }
      if (editor.replaceInDocument(token, imageDestination(result.src)) && request.current()) {
        report(result)
        return inserted
      }
    } catch (error) {
      if (!request.sameSession()) return
      if (editor.replaceInDocument(placeholder, '') && request.sameSession()) failed(error)
    }
  }

  /** 一个选择器、一次粘贴或一次原生拖放共享发起时的文档，不能逐张重新捕获。 */
  async function batch(
    request: Request, inputs: readonly (File | string)[], ref?: ImageInsertRef | null,
    { pasted = false, canStart = () => true }: { pasted?: boolean; canStart?: () => boolean } = {},
  ) {
    for (const input of inputs) {
      // 菜单失效时不再插入新占位。已插入的占位仍应随同一文档跨档完成。
      if (!request.current() || !canStart()) return
      try {
        const file = typeof input === 'string' ? new File([await io.readBytes(input)], baseName(input)) : input
        const original = safeDropName(file.name)
        const generated = pastedFileName(new Date(), file.type)
        const blockId = await insert(request, file, pasted ? generated ?? original : original ?? generated, ref)
        // 同一锚点后反复插入会逆序。只移动本批次的落点，不修改调用方的引用。
        if (blockId) ref = { type: 'afterBlock', blockId }
      } catch (error) {
        if (request.current()) failed(error)
      }
    }
  }

  async function pickAndInsert(ref?: ImageInsertRef | null, canStart: () => boolean = () => true) {
    const request = begin()
    try {
      const files = await io.pickImageFiles(true)
      await batch(request, files, ref, { canStart })
    } catch (error) {
      if (request.current()) failed(error)
    }
  }

  /** 图片菜单打开时固定目标。弹窗和命令返回后仍由块操作校验原文并登记撤销。 */
  function target(block: BlockView, index: number, canEdit: () => boolean = () => true) {
    const before = block.raw
    const doc = binding()
    const current = () => canEdit() && doc.current() && block.raw === before
    function apply(next: string | null, label: string): boolean {
      if (!current()) {
        if (doc.sameSession()) notify(t('imageDocChanged'))
        return false
      }
      if (next === null) {
        notify(t('imageFailed'))
        return false
      }
      if (editor.operations.editBlock(block, before, next, label)) return doc.current()
      notify(t('imageDocChanged'))
      return false
    }

    async function editAlt() {
      const img = listImages(before)[index]
      if (!img || !current()) return
      const alt = await prompt({ title: t('imageEditAlt'), value: img.alt })
      if (alt !== null && alt !== img.alt) apply(replaceImageAlt(before, index, alt), t('imageUndoAlt'))
    }

    async function upload(absPath: string) {
      if (!current()) return
      const command = createImageUpload(getSettings(), io.runImageCommand)
      const { url, error } = await command.upload(absPath)
      if (!url) {
        if (current()) notify(t('imageUploadFailed', { error: error ?? 'unknown' }))
        return
      }
      if (apply(replaceImageUrl(before, index, imageDestination(url)), t('imageUndoUpload'))) notify(t('imageUploaded'))
    }

    async function replace() {
      if (!current()) return
      const request = begin()
      try {
        const [file] = await io.pickImageFiles(false)
        if (!file || !current()) return
        const problem = request.validate(file)
        if (problem) return notify(t(problem))
        const result = await request.save(file.name, file)
        if (!result) return
        const next = replaceImageUrl(before, index, imageDestination(result.src))
        if (apply(next, t('imageUndoReplace'))) {
          if (result.error) report(result)
          else notify(t('imageReplaced'))
        }
      } catch (error) {
        if (current()) failed(error)
      }
    }

    return { editAlt, replace, upload }
  }

  return {
    target, pickAndInsert,
    async ingestImageFile(file: File, name: string | null, ref?: ImageInsertRef | null) {
      await insert(begin(), file, name, ref)
    },
    insertFiles: (files: readonly (File | string)[], ref: ImageInsertRef, pasted = false) =>
      batch(begin(), files, ref, { pasted }),
  }
}
