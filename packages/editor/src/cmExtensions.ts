import { closeBrackets, closeBracketsKeymap } from '@codemirror/autocomplete'
import { history } from '@codemirror/commands'
import { markdown } from '@codemirror/lang-markdown'
import { languages } from '@codemirror/language-data'
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language'
import type { Extension } from '@codemirror/state'
import { EditorView, highlightWhitespace, keymap, lineNumbers, type ViewUpdate } from '@codemirror/view'
import { tags } from '@lezer/highlight'
import type { EditorialConfig } from './cmConfig.ts'
import { findHitField } from './cmFind.ts'
import { editorKeymap, type DeferHistory } from './cmKeymap.ts'
import { pasteAsMarkdown } from './cmPaste.ts'

// 代码高亮映射 NoteFast token（低饱和），用 CSS 变量取色以适配深浅主题。
const syntaxHigh = syntaxHighlighting(
  HighlightStyle.define([
    { tag: tags.keyword, color: 'rgb(var(--code-keyword))', fontWeight: '500' },
    { tag: [tags.string, tags.attributeValue], color: 'rgb(var(--code-string))' },
    { tag: [tags.comment, tags.blockComment], color: 'rgb(var(--code-comment))', fontStyle: 'italic' },
    { tag: [tags.number, tags.bool, tags.null], color: 'rgb(var(--code-number))' },
    { tag: tags.heading, color: 'inherit', fontWeight: '650' },
    { tag: tags.strong, fontWeight: '600' },
    { tag: tags.emphasis, fontStyle: 'italic' },
    { tag: tags.link, color: 'inherit', textDecoration: 'underline' },
    { tag: tags.url, color: 'rgb(var(--muted-foreground))' },
    { tag: [tags.meta, tags.processingInstruction], color: 'rgb(var(--muted-foreground))' },
  ]),
)

const theme = EditorView.theme({
  '&': {
    fontSize: 'inherit',
    fontFamily: 'inherit',
    backgroundColor: 'transparent',
    color: 'inherit',
  },
  '.cm-content': { padding: '0', caretColor: 'rgb(var(--foreground))', fontFamily: 'inherit' },
  '.cm-line': { padding: '0' },
  '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'rgb(var(--foreground))' },
  '.cm-selectionBackground, ::selection': { backgroundColor: 'var(--selection)' },
  '&.cm-focused .cm-selectionBackground': { backgroundColor: 'var(--selection)' },
  '.cm-gutters': { display: 'none' },
  '.cm-activeLine': { backgroundColor: 'transparent' },
  '&.cm-focused': { outline: 'none' },
  '.cm-selectionMatch': { backgroundColor: 'transparent' },
})

/** 三种承载共用同一份装配规则。围栏语言按需加载，Mermaid 块可覆盖默认语法。 */
export function editorExtensions(
  config: EditorialConfig,
  onUpdate: (update: ViewUpdate) => void,
  deferHistory: DeferHistory,
): Extension {
  return [
    // 选词加链由 cmPaste 统一判断，避免内置处理器抢先改写代码块或选区。
    config.language ?? markdown({ codeLanguages: languages, pasteURLAsLink: false }),
    config.lineNumbers ? lineNumbers() : [],
    history(),
    editorKeymap(config, deferHistory),
    EditorView.lineWrapping,
    syntaxHigh,
    EditorView.updateListener.of(onUpdate),
    config.pasteHtmlAsMarkdown === false ? [] : EditorView.domEventHandlers({ paste: pasteAsMarkdown }),
    config.wholeDocument ? findHitField : [],
    theme,
    config.autoCharacterPairs ? [closeBrackets(), keymap.of(closeBracketsKeymap)] : [],
    config.showWhitespace ? highlightWhitespace() : [],
  ]
}
