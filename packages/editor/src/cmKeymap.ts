import { defaultKeymap, historyKeymap, redo, redoDepth, undoDepth } from '@codemirror/commands'
import { Prec, type Extension } from '@codemirror/state'
import { keymap, type EditorView, type KeyBinding } from '@codemirror/view'
import { expandCodeFence, formatSelection, type InlineFormat } from './cmCommands.ts'
import { STRUCTURAL_KEYS, type EditorialConfig } from './cmConfig.ts'
import { isMacLike } from './keys.ts'

export type DeferHistory = (action: (() => boolean) | undefined) => void

function format(key: string, kind: InlineFormat): KeyBinding {
  return {
    key, preventDefault: true,
    run(view) {
      formatSelection(view, kind)
      return true
    },
  }
}

/** 结构键必须抢在 Markdown 续行之前。整篇编辑器没有块，也不自动展开围栏。 */
export function editorKeymap(config: EditorialConfig, deferHistory: DeferHistory): Extension {
  const { onUndoFallback, onRedoFallback, structuralKeymap } = config
  const structure: KeyBinding[] = []
  const commands: KeyBinding[] = [
    format('Mod-b', 'bold'),
    format('Mod-i', 'italic'),
    format('Mod-e', 'code'),
    format('Mod-k', 'link'),
    {
      key: 'Mod-z',
      run(view) {
        if (undoDepth(view.state)) return false
        deferHistory(onUndoFallback)
        return true
      },
    },
    { key: 'Mod-Shift-z', run: redoOrFallback },
    { key: 'Mod-y', run: view => !isMacLike() && redoOrFallback(view) },
  ]

  // Windows 的 historyKeymap 只绑定 Ctrl+Y，Ctrl+Shift+Z 也要能重做当前 CM 的输入。
  function redoOrFallback(view: EditorView): boolean {
    if (redoDepth(view.state)) return redo(view)
    deferHistory(onRedoFallback)
    return true
  }

  if (!config.wholeDocument && !config.largeDocument) {
    for (const key of STRUCTURAL_KEYS) {
      const run = structuralKeymap?.[key]
      if (run) structure.push({ key, run })
    }
    commands.push({ key: 'Enter', run: expandCodeFence })
  }
  return [
    Prec.highest(keymap.of(structure)),
    Prec.high(keymap.of(commands)),
    keymap.of([...defaultKeymap, ...historyKeymap]),
  ]
}
