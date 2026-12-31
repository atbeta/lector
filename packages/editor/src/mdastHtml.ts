import type { MdastBlocks, MarkdownContext } from './mdastTypes.ts'
import { createLinkDefinitions } from './markdownReferences.ts'
import { createMathPreview } from './mathPreview.ts'
import { createMarkdownBlocks } from './markdownBlocks.ts'

type SyntaxSettings = MarkdownContext['settings']

/** 一个块渲染器对应一份预览状态。临时切档可以复用，换文档必须 reset。 */
export function createMdastRenderer(settings: SyntaxSettings) {
  const refs = createLinkDefinitions()
  const math = createMathPreview()
  const context = { settings, resolve: refs.resolve, readMath: math.read }
  return {
    renderBlockHtml: createMarkdownBlocks(context),
    setLinkDefinitions: refs.setLinkDefinitions,
    addLinkDefinitions: refs.addLinkDefinitions,
    preRenderMath(blocks: MdastBlocks) {
      if (context.settings.math) return math.preRenderMath(blocks)
    },
    configure(next: SyntaxSettings) {
      context.settings = next
    },
    reset() {
      refs.clear()
      math.clear()
    },
  }
}
