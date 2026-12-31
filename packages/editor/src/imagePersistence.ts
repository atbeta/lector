import { imagePipeline, type EditorSettings, type ImagePipeline } from '@lector/core'
import { expandImageDir, fileToBase64, imageContentHash } from './imageInsert.ts'
import { createImageUpload, runImageIngest, type ImageIngestResult } from './imageUpload.ts'
import { docStem, isAbsolutePath } from './paths.ts'

export type ImageStorageIO = Pick<typeof import('@lector/shell-web'),
  'detectEnv' | 'saveImage' | 'stageImage' | 'discardStagedImage' | 'runImageCommand'>

interface ImageDocument {
  sessionId: number
  path: string | null
}

const MAX_IMAGE_BYTES = 15 * 1024 * 1024

/** 即使不留副本，也要把上传失败时的兜底目录计入去重键。 */
export function imageDedupKey(
  hash: string,
  plan: ImagePipeline,
  config?: ReturnType<typeof createImageUpload>['config'],
): string {
  return JSON.stringify([hash, plan.copy, plan.copyDir, plan.upload, plan.upload === 'auto' ? config : null])
}

/** 每个编辑器独立持有当前文档的任务。即使路径相同，重开后也不能复用旧结果。 */
export function createImagePersistence(io: ImageStorageIO) {
  let active: ImageDocument | undefined
  let cache = new Map<string, Promise<ImageIngestResult>>()

  function capture(doc: ImageDocument & { current(): boolean }, settings: EditorSettings) {
    const { path, sessionId, current } = doc
    if (active?.sessionId !== sessionId || active.path !== path) {
      active = { sessionId, path }
      cache = new Map()
    }
    // 在第一个 await 前固定目录、命令和缓存。旧任务只能结算旧表。
    const tasks = cache
    const plan = imagePipeline(settings)
    const { upload, config } = createImageUpload(settings, io.runImageCommand)

    function validate(file: File) {
      if (file.size > MAX_IMAGE_BYTES) return 'imageTooLarge'
      if (io.detectEnv() !== 'shell' || !path || !isAbsolutePath(path)) return 'imageNeedFile'
      return null
    }

    async function save(name: string, file: File): Promise<ImageIngestResult | null> {
      if (!path || validate(file) || !current()) return null
      const bytes = await file.arrayBuffer()
      if (!current()) return null
      const hash = await imageContentHash(bytes)
      if (!current()) return null
      const key = imageDedupKey(hash, plan, config)
      const existing = tasks.get(key)
      if (existing) return existing

      const dir = expandImageDir(plan.copyDir, docStem(path)) ?? 'images'
      // 暂存或复制过程中换文档，不再启动上传或补写副本。已暂存的文件仍由上传流程释放。
      function ensureCurrent() {
        if (!current()) throw new Error('Stale image request')
      }
      const task = runImageIngest(plan, name, fileToBase64(bytes), {
        async copy(filename, data) {
          ensureCurrent()
          return io.saveImage(path, filename, data, dir)
        },
        stage: io.stageImage,
        discard: io.discardStagedImage,
        async upload(absPath) {
          ensureCurrent()
          return upload(absPath)
        },
      })
      tasks.set(key, task)
      try {
        const result = await task
        // 失败后仍使用本地副本，但下次粘贴允许重新上传。
        if (plan.upload === 'auto' && !result.uploaded) tasks.delete(key)
        return result
      } catch (error) {
        tasks.delete(key)
        if (!current()) return null
        throw error
      }
    }

    return { validate, save }
  }

  return { capture }
}
