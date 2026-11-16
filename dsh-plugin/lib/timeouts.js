/**
 * 每个工具自己的 MCP 请求超时。
 *
 * 关键点：`connectZotero` 的默认超时是 30 秒，而推荐要抓引文与期刊指标，
 * 经常跑几分钟——用默认值会在 30 秒时被自己中断，表现为"操作被中止"。
 * 这里按工具的声明超时给对应值，留一点余量给网络。
 */
export const TOOL_TIMEOUTS = {
  connect: 60_000,
  search: 90_000,
  details: 90_000,
  collections: 90_000,
  citationNetwork: 240_000,
  recommend: 900_000,
  addToCollection: 180_000,
}

/**
 * 连接并带上指定超时。
 *
 * @param {typeof import('./zotero.js').connectZotero} connect
 * @param {Record<string, string | undefined>} env
 * @param {number} timeoutMs
 */
export function connectWith(connect, env, timeoutMs) {
  return connect(env, { timeoutMs })
}
