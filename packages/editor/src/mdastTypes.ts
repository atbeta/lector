import type { PreviewSettings } from './blockPaint.ts'

export interface MathResult {
  html: string
  failed: boolean
}

export interface MarkdownContext {
  settings: Pick<PreviewSettings, 'markHighlight' | 'math' | 'emojiShortcodes'>
  resolve(node: MdastNode): MdastNode | undefined
  readMath(tex: string, display: boolean): MathResult | undefined
}

// core 的块可能携带单个根、多个根或空值。这里只声明预览读取的 mdast 字段。
export interface MdastNode {
  type: string
  value?: string
  depth?: number
  ordered?: boolean
  start?: number
  lang?: string
  url?: string
  title?: string | null
  alt?: string | null
  checked?: boolean | null
  identifier?: string
  label?: string | null
  referenceType?: string
  align?: Array<'left' | 'right' | 'center' | null> | null
  children?: MdastNode[]
}

export type MdastBlocks = ReadonlyArray<{ mdast: unknown }>
