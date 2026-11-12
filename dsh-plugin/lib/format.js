/**
 * 纯函数辅助：参数归一、结果摘要、文本块。
 *
 * 单独成文件是为了能被 node:test 直接导入（lib/index.js 依赖 @deepseek-ai/dsh-tools，
 * 在仓库内没有安装该 peer 依赖时无法加载）。
 */

/** 逗号或空白分隔的条目键列表 → 去重后的数组。 */
export function splitItemKeys(value) {
  if (typeof value !== 'string') return []
  const seen = new Set()
  const keys = []
  for (const raw of value.split(/[,，\s]+/)) {
    const key = raw.trim()
    if (!key) continue
    if (seen.has(key)) continue
    seen.add(key)
    keys.push(key)
  }
  return keys
}

/** 把库内统一的信封压成一句话结论，供模型直接引用。 */
export function summarize(envelope) {
  const status = envelope?.status ?? 'unknown'
  const note = envelope?.note ? `（${envelope.note}）` : ''
  const error = envelope?.error?.message ? `（${envelope.error.message}）` : ''
  return `状态：${status}${note}${error}`
}

export function textBlock(text) {
  return [{ type: 'text', text }]
}

export function clampInt(value, fallback, min, max) {
  const raw = Number(value)
  if (!Number.isFinite(raw)) return fallback
  return Math.min(Math.max(Math.trunc(raw), min), max)
}
