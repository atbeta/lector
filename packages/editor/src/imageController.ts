import {
  imagePipeline,
  listImages,
  markdownImageIndex,
  type BlockView,
} from '@lector/core'
import {
  detectEnv,
  discardStagedImage,
  pickImageFiles,
  readBytes,
  revealInFolder,
  runImageCommand,
  writeClipboardImage,
  saveImage,
  stageImage,
} from '@lector/shell-web'
import { protectMenu } from './menuPolicy.ts'
import { getSettings } from './settings.ts'
import { showPrompt } from './dialog.ts'
import { showInLightbox } from './lightbox.ts'
import { assetLocalPath } from './asset.ts'
import { clipboardImageSource } from './imageClipboard.ts'
import { showToast, copyText } from './feedback.ts'
import { showContextMenu, type ContextMenuItem } from './contextMenu.ts'
import { t } from './i18n.ts'
import { createImageWriteback, type ImageIO } from './imageWriteback.ts'
import type { DocumentEditor } from './documentEditor.ts'

const defaultImageIO: ImageIO = {
  detectEnv, pickImageFiles, readBytes, runImageCommand, saveImage, stageImage, discardStagedImage,
}

export function createImageController({ editor, io = defaultImageIO }: {
  io?: ImageIO
  editor: Pick<
    DocumentEditor,
    | 'getSession' | 'getViewMode' | 'focusBlock' | 'operations' | 'file'
    | 'insertImageMarkdownAtCaret' | 'replaceInDocument'
  >
}) {
  const { target: actionsFor, ...insertion } = createImageWriteback({
    editor, io, getSettings, prompt: showPrompt, notify: showToast,
  })

  /**
   * 图片在正文里的归属：哪个块、块内第几张 Markdown 图。
   * HTML `<img>` 带 data-html-img，不算进 listImages 下标；index 为 null 时
   * 只给「看 / 编辑源码（聚焦该块）」——改 alt / 替换 / 上传会对错另一张。
   */
  function imageTarget(img: HTMLImageElement): { block: BlockView; index: number | null } | null {
    const blockEl = img.closest<HTMLElement>('.block')
    const id = blockEl?.dataset.blockId
    const block = id ? editor.getSession().blocks.find((b) => b.id === id) : undefined
    if (!block || !blockEl) return null
    const imgs = Array.from(blockEl.querySelectorAll<HTMLImageElement>('img'))
    const clicked = imgs.indexOf(img)
    if (clicked < 0) return null
    const index = markdownImageIndex(
      imgs.map((el) => el.hasAttribute('data-html-img')),
      clicked,
    )
    return { block, index }
  }

  /** 「编辑源码」：聚焦该块，把光标放到这张图的语法上（预览收起、露出 markdown）。 */
  function focusImageSource(block: BlockView, index: number): void {
    const node = listImages(block.raw)[index]
    if (!node) {
      editor.focusBlock(block.id)
      return
    }
    editor.focusBlock(block.id, { mode: 'pos', pos: node.start })
  }

  /**
   * 图片动作菜单：只放「针对这一张图」能做的事。
   *
   * 点击图片的意图是「看一眼 / 换个地址 / 拿到它」，不是编辑源码——
   * 所以「查看原图」排第一，其余按可用性出现：外链图没有本地路径，就不给
   * 「在文件夹中显示」；像素能拿到时给「复制图片」；没配上传命令，就不给「上传到图床」。
   */
  function imageMenuItems(img: HTMLImageElement): ContextMenuItem[] {
    const target = imageTarget(img)
    const raw = target?.block.raw
    const live = () => !target || (target.block.raw === raw && editor.getSession().blocks.includes(target.block))
    const canEdit = () => editor.getViewMode() === 'edit' && live()
    const actions = target?.index != null ? actionsFor(target.block, target.index, canEdit) : null
    const items: ContextMenuItem[] = [
      { label: t('imageView'), run: () => showInLightbox(img.src, img.alt) },
    ]
    if (target) {
      const mdIndex = target.index
      if (mdIndex != null && actions) {
        items.push({ label: t('imageEditAlt'), mutates: true, run: () => void actions.editAlt() })
        items.push({ label: t('imageReplace'), mutates: true, run: () => void actions.replace() })
        items.push({ label: t('imageEditSource'), mutates: true, run: () => focusImageSource(target.block, mdIndex) })
      } else {
        // HTML <img>：没有 Markdown 语法可改，只聚焦该块露出源码
        items.push({ label: t('imageEditSource'), mutates: true, run: () => editor.focusBlock(target.block.id) })
      }
      // 块级动作：图片块也是块，删除/插入段落与普通块共用同一套 operations
      items.push({
        separatorBefore: true,
        label: t('imageDelete'),
        danger: true,
        mutates: true,
        run: () => editor.operations.deleteBlock(target.block.id),
      })
      items.push({
        label: t('menuInsertBefore'),
        mutates: true,
        run: () => editor.operations.insertParagraphBefore(target.block.id),
      })
      items.push({
        label: t('menuInsertAfter'),
        mutates: true,
        run: () => editor.operations.insertParagraphAfter(target.block.id),
      })
    }
    const local = assetLocalPath(img.src)
    const copySource = clipboardImageSource(img.src)
    if (local) {
      items.push({
        separatorBefore: true,
        label: t('menuReveal'),
        run: () => void revealInFolder(local).catch(() => showToast(t('openFailed'))),
      })
    }
    if (copySource) {
      items.push({
        separatorBefore: !local,
        label: t('menuCopyImage'),
        run: () => void copyDisplayedImage(copySource),
      })
    }
    items.push({
      separatorBefore: !local && !copySource,
      label: t('menuCopyImagePath'),
      run: () => void copyText(local ?? img.getAttribute('src') ?? '', t('menuCopied')),
    })
    // 上传项的条件只有两条：配了命令、这张图手上有本地文件。
    // 与「自动上传」开关**无关**——不自动上传正是手动上传存在的理由；
    // 已经指向图床的图（src 是 http(s)）没有本地文件，也就没什么可传的。
    if (actions && local && imagePipeline(getSettings()).upload !== 'off') {
      items.push({
        separatorBefore: true,
        label: t('imageUpload'),
        // 上传会回写正文里的图片地址，属于改文档
        mutates: true,
        run: () => void actions.upload(local),
      })
    }
    // 左键和右键都可能打开这份菜单。结构命令只收 id，执行前必须复核原块对象。
    return protectMenu(items, editor.getViewMode, () => img.isConnected && live())
  }

  async function copyDisplayedImage(source: string): Promise<void> {
    try {
      await writeClipboardImage(source)
      showToast(t('menuCopied'))
    } catch (err) {
      console.error('[lector] copy image', err)
      showToast(t('codeCopyFailed'))
    }
  }

  /**
   * 正文图片加载失败的弱化提示：不换 DOM（点击、灯箱、动作菜单全部保持现状），
   * 只给 img 加态 + 用 data-tip 悬浮给出原始地址。不弹 toast——破图在阅读时是常态
   * （相对路径随文档移动失效），不该打断。
   */
  function mountImageErrorState(signal: AbortSignal): void {
    document.addEventListener(
      'error',
      (e) => {
        const el = e.target as HTMLImageElement | null
        if (!el || el.tagName !== 'IMG' || !el.closest('.reading-prose')) return
        if (el.classList.contains('img-broken')) return
        el.classList.add('img-broken')
        el.dataset.tip = `${t('imageLoadFailed')}：${el.getAttribute('src') ?? ''}`
      },
      { capture: true, signal }, // error 事件不冒泡
    )
  }

  /**
   * 点击正文图片 → 弹图片动作菜单（锚在图片下沿，放不下会自动收进视口）。
   *
   * 用左键不是因为惯常，而是这里没有「选中图片」这个态：点图片最想要的是
   * 拿到针对它的几个动作。查看原图降为菜单第一项。
   */
  function mountImageActions(signal: AbortSignal): void {
    mountImageErrorState(signal)
    document.addEventListener(
      'click',
      (e) => {
        const target = e.target as HTMLElement | null
        if (!target || target.tagName !== 'IMG' || !target.closest('.reading-prose')) return
        // 阅读档：左键直接全屏看原图，和 mermaid 一致——阅读时点图的意思就是"我要看大图"，
        // 不该先弹一个以编辑动作为主的菜单。
        // 编辑档：左键给动作菜单（"编辑源码 / 替换图片"都在那里）。
        // 右键在任何档位都还是完整菜单（另有 contextmenu 绑定）。
        if (editor.getViewMode() === 'read') {
          e.preventDefault()
          e.stopPropagation()
          showInLightbox((target as HTMLImageElement).src, (target as HTMLImageElement).alt)
          return
        }
        e.preventDefault()
        e.stopPropagation()
        const r = (target as HTMLImageElement).getBoundingClientRect()
        showContextMenu(imageMenuItems(target as HTMLImageElement), r.left, r.bottom + 4)
      },
      { capture: true, signal },
    )
  }

  return { imageMenuItems, mountImageActions, ...insertion }
}

export type ImageController = ReturnType<typeof createImageController>
