/**
 * mermaid 列为 secure 的键：谁传都会被它自己丢掉——包括文档里的 `%%{init}%%` 指令
 * （实测过：指令里写 `securityLevel: "loose"` 加 `click ... call fn()`，点击不会执行）。
 *
 * 我们**再手动剥一层**，不把安全属性寄托在库的内部实现上：将来 mermaid 调整那张表，
 * 这一层还在。这几个键决定的是「图里能不能跑脚本/能塞多大」，不属于主题自定义的范围。
 */
const MERMAID_SECURE_KEYS = [
  'securityLevel',
  'startOnLoad',
  'maxTextSize',
  'maxEdges',
  'suppressErrorRendering',
]

/**
 * 深合并：用户配置盖在我们的默认之上。用户配置里的 secure keys 一律忽略。
 *
 * 逐层合并（而不是整份替换）是必须的：用户只写 `{"themeVariables": {"lineColor": "red"}}`
 * 时，其余几十个色仍要保留我们按主题算出来的值——整份替换会让图瞬间变回 mermaid 自带的
 * 淡紫默认（那正是当初要绑 token 的原因）。数组与标量按「后者胜」处理。
 */
export function mergeMermaidConfig(
  base: Record<string, unknown>,
  user: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...base }
  for (const [k, v] of Object.entries(user)) {
    if (MERMAID_SECURE_KEYS.includes(k)) continue
    const prev = out[k]
    const bothPlainObjects =
      v !== null &&
      typeof v === 'object' &&
      !Array.isArray(v) &&
      prev !== null &&
      typeof prev === 'object' &&
      !Array.isArray(prev)
    out[k] = bothPlainObjects
      ? mergeMermaidConfig(prev as Record<string, unknown>, v as Record<string, unknown>)
      : v
  }
  return out
}

/**
 * 解析用户配置。返回 null 表示「没有配置」，error 供设置面板显示。
 *
 * 只接受 JSON 对象：一段合法的 JSON 数组/数字对 mermaid 没有意义，早点说清楚比
 * 让它悄悄不生效好。
 */
export function parseMermaidConfig(text: string): {
  config: Record<string, unknown> | null
  error: string | null
} {
  const raw = text.trim()
  if (!raw) return { config: null, error: null }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (err) {
    return { config: null, error: err instanceof Error ? err.message : String(err) }
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { config: null, error: 'not an object' }
  }
  return { config: parsed as Record<string, unknown>, error: null }
}

/**
 * 由设置里的原文算出「本次生效的用户配置」。纯函数，单独测。
 *
 * 三种输入三种处置，别混：
 *   - 合法对象 → 生效；
 *   - **空** → 没有用户配置，回到默认（指纹也要清掉，否则清空输入框不生效）；
 *   - 解析失败 → 沿用上一份能用的。用户是边打边看的，敲到一半必然不合法
 *     （少个花括号而已），那时把图全渲染回默认色比什么都不做更糟。
 */
export function nextUserConfig(
  text: string,
  prev: { config: Record<string, unknown> | null; signature: string },
): { config: Record<string, unknown> | null; signature: string } {
  const { config, error } = parseMermaidConfig(text)
  if (config) return { config, signature: JSON.stringify(config) }
  if (!error) return { config: null, signature: '' }
  return prev
}
