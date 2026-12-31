import { expect, test } from 'bun:test'
import { parseBlocks } from '@lector/core'
import { getLocale, t } from '../src/i18n.ts'
import { saveStateText, statusSummary } from '../src/statusSummary.ts'

function unexpected(): never {
  throw new Error('不应读取这个承载')
}

test('块档读取分块统计并跟随脏块更新，链接地址不计入正文词数', () => {
  const blocks = parseBlocks('# Hi\n\n[甲](https://example.com)')
  const host = { sourcePlainText: () => null, getLargeInfo: unexpected }
  const summary = statusSummary(blocks, false, host, true)
  expect(summary.visible).toEqual([t('statWords', { n: 2 }), t('statReading', { n: 1 })])
  expect(summary.tip).toContain(t('statSections', { n: 1 }))
  const last = blocks.at(-1)!
  last.raw = '甲乙'
  last.dirty = true
  expect(statusSummary(blocks, false, host, true).visible[0]).toBe(t('statWords', { n: 3 }))
})

test('源码档忽略旧块表，按码点计算字符并保留末尾空行', () => {
  const blocks = parseBlocks('old')
  const host = { sourcePlainText: () => '# 甲😀\n## 乙\n', getLargeInfo: unexpected }
  const summary = statusSummary(blocks, false, host, false)
  expect(summary.visible).toEqual([t('statWords', { n: 2 }), t('statLines', { n: 3 })])
  expect(summary.tip).toBe([
    t('statWords', { n: 2 }), t('statChars', { n: 10 }), t('statLines', { n: 3 }),
    t('statSections', { n: 2 }), t('statReading', { n: 1 }),
  ].join(' · '))
  host.sourcePlainText = () => ''
  expect(statusSummary(blocks, false, host, true).visible).toEqual([t('statEmpty')])
})

test('大文件只展示体积、行数和已完成的后台词数，不读取整篇文本', () => {
  const info = { bytes: 1572864, totalLines: 1234, words: null as number | null }
  const host = { sourcePlainText: unexpected, getLargeInfo: () => info }
  const size = t('statLargeFile', { size: '1.5', lines: '1,234' })
  expect(statusSummary([], true, host, true).visible).toEqual([size])
  info.words = 0
  expect(statusSummary([], true, host, true).visible).toEqual([size, t('statWords', { n: 0 })])
})

test('分片解析先显示已知的行数，未获得读数时显示解析提示', () => {
  const blocks = parseBlocks('first')
  blocks[0]!.kind = 'pending'
  const info = { bytes: 0, totalLines: 0, words: null as number | null }
  const host = { sourcePlainText: unexpected, getLargeInfo: () => info }
  expect(statusSummary(blocks, false, host, true).visible).toEqual([t('statParsing')])
  info.totalLines = 5
  expect(statusSummary(blocks, false, host, true).visible).toEqual([t('statLines', { n: 5 })])
  info.words = 42
  expect(statusSummary(blocks, false, host, true).visible).toEqual([t('statWords', { n: 42 }), t('statLines', { n: 5 })])
})

test('保存中优先于未保存，时间戳零也按当前语言显示时间', () => {
  expect(saveStateText({ saving: true, dirty: true, savedAt: 0 })).toBe(t('statSaving'))
  expect(saveStateText({ saving: false, dirty: true, savedAt: 0 })).toBe(t('statUnsaved'))
  expect(saveStateText({ saving: false, dirty: false, savedAt: null })).toBe(t('statSavedAt'))
  const time = new Date(0).toLocaleTimeString(getLocale(), { hour: '2-digit', minute: '2-digit' })
  expect(saveStateText({ saving: false, dirty: false, savedAt: 0 })).toBe(t('statSavedTime', { time }))
})
