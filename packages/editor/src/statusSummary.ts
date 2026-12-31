import { countBlocks, countWordsApprox, formatCount, readingMinutes } from '@lector/core'
import type { DocumentEditor } from './documentEditor.ts'
import type { DocumentSession } from './documentSession.ts'
import { getLocale, t } from './i18n.ts'

type StatsHost = Pick<DocumentEditor, 'getLargeInfo' | 'sourcePlainText'>

/** 源码档读取整篇 CM 的实时文本，不重解析块表。字符按 Unicode 码点计。 */
function sourceStats(text: string) {
  let lines = text ? 1 : 0
  let chars = 0
  for (const ch of text) {
    chars++
    if (ch === '\n') lines++
  }
  const sections = text.match(/^#{1,6}[ \t]/gm)?.length ?? 0
  return { words: countWordsApprox(text), chars, lines, sections }
}

/** 大文件和尾部解析中的文档只用后台读数，不扫描占位块或整篇 CM。 */
export function statusSummary(blocks: DocumentSession['blocks'], large: boolean, host: StatsHost, reading: boolean) {
  if (large || blocks.some(block => block.kind === 'pending')) {
    const { bytes, totalLines, words } = host.getLargeInfo()
    const items: string[] = []
    if (large) {
      items.push(t('statLargeFile', { lines: formatCount(totalLines), size: (bytes / 1048576).toFixed(1) }))
    }
    if (words !== null) items.push(t('statWords', { n: formatCount(words) }))
    if (!large && totalLines > 0) items.push(t('statLines', { n: formatCount(totalLines) }))
    return { visible: items.length ? items : [t('statParsing')], tip: '' }
  }

  const live = host.sourcePlainText()
  const stats = live === null
    ? { ...countBlocks(blocks), sections: blocks.filter(block => block.kind === 'heading').length }
    : sourceStats(live)
  if (!stats.words) return { visible: [t('statEmpty')], tip: '' }
  const words = t('statWords', { n: formatCount(stats.words) })
  const lines = t('statLines', { n: formatCount(stats.lines) })
  const duration = t('statReading', { n: readingMinutes(stats) })
  const items = [words, t('statChars', { n: formatCount(stats.chars) }), lines]
  if (stats.sections) items.push(t('statSections', { n: stats.sections }))
  items.push(duration)
  return { visible: [words, reading ? duration : lines], tip: items.join(' · ') }
}

export function saveStateText({ saving, dirty, savedAt }: Pick<DocumentSession, 'saving' | 'dirty' | 'savedAt'>) {
  if (saving) return t('statSaving')
  if (dirty) return t('statUnsaved')
  if (savedAt === null) return t('statSavedAt')
  const time = new Date(savedAt).toLocaleTimeString(getLocale(), { hour: '2-digit', minute: '2-digit' })
  return t('statSavedTime', { time })
}
