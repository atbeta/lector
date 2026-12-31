import type { EditorSettings, ImagePipeline } from '@lector/core'
import type { runImageCommand } from '@lector/shell-web'

/**
 * 引号感知地拆分用户填的「完整命令」：`picgo upload` 或 `"D:\My Tools\x.exe" -d`。
 * 返回可执行名 + 前置参数（图片路径由调用方追加在最后）。
 */
export function splitUploadCommand(input: string): { command: string; preArgs: string[] } {
  const trimmed = input.trim()
  if (!trimmed) return { command: '', preArgs: [] }
  const parts: string[] = []
  let cur = ''
  let inQuote = false
  for (const ch of trimmed) {
    if (ch === '"') {
      inQuote = !inQuote
      continue
    }
    if (ch === ' ' && !inQuote) {
      if (cur) {
        parts.push(cur)
        cur = ''
      }
      continue
    }
    cur += ch
  }
  if (cur) parts.push(cur)
  if (parts.length === 0) return { command: '', preArgs: [] }
  return { command: parts[0] as string, preArgs: parts.slice(1) }
}

/**
 * 插图要用的四个外部动作。真实实现走壳（save_image / stage_image / run_image_command /
 * discard_staged_image），测试里换成假的——这样「哪一种组合走哪条路」能直接断言，
 * 不必搭一台浏览器、更不必真去传一次图。
 */
export interface ImageEffects {
  /** 落一份本地副本，返回正斜杠相对路径与绝对路径（上传命令吃后者）。 */
  copy(name: string, base64: string): Promise<{ relative_path: string; abs_path: string | null }>
  /** 暂存成系统临时文件；壳里没有这条命令（旧版本）时给 null。 */
  stage(name: string, base64: string): Promise<string | null>
  /** 跑上传命令：成功给 URL，失败给原因。 */
  upload(absPath: string | null): Promise<{ url: string | null; error: string | null }>
  /** 删掉暂存文件。 */
  discard(absPath: string): Promise<void>
}

export interface ImageIngestResult {
  /** 写进正文的 src：本地相对路径，或图床 URL。 */
  src: string
  /** 上传成功了吗。 */
  uploaded: boolean
  /** 这次之后磁盘上有没有这份图的本地副本。 */
  copied: boolean
  /** 上传失败的原因（成功或没走上传时为 null）。 */
  error: string | null
}

/** 在动作发起时固定参数，等待选图或写盘期间修改设置只影响下一次操作。 */
export function createImageUpload(settings: EditorSettings, run: typeof runImageCommand) {
  const { command, preArgs } = splitUploadCommand(settings.imageCommand)
  const args = [...preArgs, ...settings.imageCommandArgs]
  const timeout = settings.imageCommandTimeoutMs
  const upload: ImageEffects['upload'] = async path => {
    if (!command || !path) return { url: null, error: 'no command' }
    try {
      const result = await run(command, args, path, timeout)
      if (result.ok && result.url && /^https?:\/\/\S+$/i.test(result.url)) {
        return { url: result.url, error: null }
      }
      return { url: null, error: result.error || 'unknown' }
    } catch (error) {
      return { url: null, error: String(error) }
    }
  }
  return { upload, config: { command, args, timeout } }
}

/** 复制与上传的组合只在这里执行。上传失败时保留已有副本，或补落一份。 */
export async function runImageIngest(
  plan: ImagePipeline,
  name: string,
  base64: string,
  fx: ImageEffects,
): Promise<ImageIngestResult> {
  const local = async (error: string | null) => {
    const { relative_path } = await fx.copy(name, base64)
    return { src: relative_path, uploaded: false, copied: true, error }
  }
  if (plan.upload !== 'auto') return local(null)

  async function upload(path: string | null) {
    try {
      return await fx.upload(path)
    } catch (error) {
      return { url: null, error: String(error) }
    }
  }

  // 旧壳不支持暂存，或暂存不可用时，先留副本再上传。
  const staged = plan.copy ? null : await fx.stage(name, base64).catch(() => null)
  if (!staged) {
    const copy = await fx.copy(name, base64)
    const up = await upload(copy.abs_path)
    return { src: up.url ?? copy.relative_path, uploaded: !!up.url, copied: true, error: up.error }
  }

  let up
  try {
    up = await upload(staged)
  } finally {
    // 清理失败不应吞掉已获得的 URL，也不能阻断失败后的本地兜底。
    await fx.discard(staged).catch(() => {})
  }
  if (!up.url) return local(up.error)
  return { src: up.url, uploaded: true, copied: false, error: null }
}
