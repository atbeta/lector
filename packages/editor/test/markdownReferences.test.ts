import { expect, test } from 'bun:test'
import { createLinkDefinitions, mdastHasLinkReference } from '../src/markdownReferences.ts'

const def = { type: 'definition', identifier: 'k', url: 'https://a.cn', title: 'a' }

test('多根和嵌套容器按顺序取首个定义，后续重复定义不影响重绘', () => {
  const table = createLinkDefinitions()
  const container = { type: 'blockquote', children: [{ type: 'list', children: [def] }] }
  const duplicate = { ...def, url: 'https://b.cn' }
  expect(table.addLinkDefinitions([{ mdast: [null, container, duplicate] }])).toBe(true)
  expect(table.addLinkDefinitions([{ mdast: duplicate }])).toBe(false)
  expect(table.resolve({ type: 'imageReference', identifier: 'k', alt: 'logo' }))
    .toEqual({ type: 'image', url: def.url, alt: 'logo' })
  expect(table.setLinkDefinitions([{ mdast: def }])).toBe(false)
  expect(table.setLinkDefinitions([{ mdast: { ...def, title: 'b' } }])).toBe(true)
  expect(table.resolve({ type: 'linkReference', identifier: 'k' })?.title).toBe('b')
})

test('仅引用式链接和图片依赖定义表，定义和普通链接不触发重绘', () => {
  const wrapped = (type: string) => [{ type: 'paragraph', children: [{ type }] }]
  expect(mdastHasLinkReference(wrapped('linkReference'))).toBe(true)
  expect(mdastHasLinkReference(wrapped('imageReference'))).toBe(true)
  expect(mdastHasLinkReference([null, def, ...wrapped('link'), ...wrapped('image')])).toBe(false)
})
