/**
 * dsh-zotero-paper-enricher — 把 Zotero 插件（论文摘要与全文补全）的能力接成 DSH 工具。
 *
 * 设计边界：
 * - 本插件不解析 PDF、不抓取元数据、不做推荐计算：这些都在 Zotero 插件里；
 * - 本插件只负责发现端点、取配对凭据、把工具调用转成 MCP 请求并渲染结果；
 * - 端点端口、凭据都不写死；找不到时给出可操作的提示而不是静默失败；
 * - 只与本机回环地址通信，不上传任何内容。
 *
 * 工具命名统一 `zotero_` 前缀，避免与 DSH 原生 MCP 客户端的 `mcp__*` 撞名。
 */

import { defineTool } from '@deepseek-ai/dsh-tools'
import { buildEnv, connectZotero, resolveCredentials, readDiscovery } from './zotero.js'
import { clampInt, splitItemKeys, summarize, textBlock } from './format.js'
import { TOOL_TIMEOUTS } from './timeouts.js'
import { enrichCandidates } from './metadata.js'

/** 连接并把 MCP 请求超时对齐到该工具的耗时预期（默认 30 秒会把推荐截断）。 */
const connect = (env, timeoutMs) => connectZotero(env, { timeoutMs })

export const name = 'dsh-zotero-paper-enricher'
export const inject = ['tools']

const DEFAULT_ITEM_KEY_TIP =
  'itemKey 是 Zotero 条目键（8 位左右字母数字），不是条目标题；用 zotero_search_items 按题名/DOI 查到。'
const WRITE_TIP =
  '本工具会真的改文库（新增条目或收藏夹成员关系）。用户没有明确要求写入时，先只读推荐、把候选列给用户确认。'

/** 组装 item 引用数组；所有工具共用。 */
function itemRefs(libraryId, keys) {
  const library = Number.isInteger(libraryId) && libraryId > 0 ? libraryId : 1
  return keys.map((itemKey) => ({ libraryId: library, itemKey }))
}

function requireKeys(value) {
  const keys = splitItemKeys(value)
  if (keys.length === 0) throw new Error(`itemKeys 不能为空。${DEFAULT_ITEM_KEY_TIP}`)
  return keys
}

function requireCollection(libraryId, collectionKey) {
  const key = typeof collectionKey === 'string' ? collectionKey.trim() : ''
  if (!key) throw new Error('collectionKey 不能为空；先用 zotero_collections 列出可用收藏夹。')
  const library = Number.isInteger(libraryId) && libraryId > 0 ? libraryId : 1
  return { libraryId: library, collectionKey: key }
}

const DETAILS_SCHEMA = {
  type: 'object',
  additionalProperties: true,
}

export function apply(ctx, raw) {
  // 配置来自 profile 的 cordis.patch.yml（config:）。
  // 与 dsh-opencode-go 的 apiKeyEnv 同一约定：配置里只放环境变量名，不放密钥本体。
  const env = buildEnv(raw?.config ?? raw ?? {})
  // ---- 连接诊断 -------------------------------------------------------
  ctx.tools.register(
    defineTool({
      name: 'zotero_connect',
      description:
        '检查与 Zotero 插件的连接：端点文件、插件版本、协议/契约版本、就绪状态、当前客户端权限与可用工具。' +
        '其它 zotero_* 工具报"找不到端点/没有凭据"时先跑这个。只读，不改文库。',
      parameters: {},
      output: { schema: DETAILS_SCHEMA, render: (_args, value) => textBlock(renderConnect(value)) },
      execute: async () => {
        const discovery = readDiscovery(env)
        const credentials = resolveCredentials(env)
        const report = {
          endpointFile: discovery.path,
          endpointOk: discovery.ok,
          endpointReason: discovery.ok ? null : discovery.reason,
          credentialsOk: credentials.ok,
          credentialsReason: credentials.ok ? null : credentials.reason,
          clientId: credentials.ok ? credentials.clientId : null,
        }
        if (!discovery.ok) return report
        // 连接本身也验证凭据：候选里只有被端点接受的那一个会被用上。
        const { client, info } = await connectZotero(env)
        const capabilities = await client.callTool('get_capabilities')
        return {
          ...report,
          clientId: info.clientId,
          info,
          ready: capabilities?.value?.ready ?? null,
          permissions: capabilities?.value?.permissions ?? [],
          tools: (capabilities?.value?.tools ?? [])
            .filter((tool) => tool.available)
            .map((tool) => tool.name),
        }
      },
      timeoutMs: 30_000,
    }),
  )

  // ---- 检索 -----------------------------------------------------------
  ctx.tools.register(
    defineTool({
      name: 'zotero_search_items',
      description:
        '在 Zotero 文库中检索文献条目（按题名/DOI/摘要文本、收藏夹或缺失字段），返回条目键。' +
        '只返回文献条目，不含笔记、附件、网页。这是拿到 itemKey 的入口。',
      parameters: {
        text: { type: 'string', description: '题名/DOI/摘要里的关键词；省略则按其它条件浏览。' },
        collectionKey: { type: 'string', description: '限定收藏夹键；省略表示整个文库。' },
        libraryId: { type: 'number', description: '文库 ID，默认 1（个人文库）。' },
        limit: { type: 'number', description: '返回条数上限，默认 20，最大 200。' },
      },
      output: { schema: DETAILS_SCHEMA, render: (_args, value) => textBlock(renderSearch(value)) },
      execute: async (args) => {
        const { client } = await connectZotero(env)
        const payload = { limit: clampInt(args.limit, 20, 1, 200) }
        const text = typeof args.text === 'string' ? args.text.trim() : ''
        if (text) payload.text = text
        if (args.collectionKey) payload.collection = requireCollection(args.libraryId, args.collectionKey)
        const envelope = await client.callTool('search_items', payload)
        return envelope
      },
      timeoutMs: 60_000,
    }),
  )

  // ---- 条目详情 -------------------------------------------------------
  ctx.tools.register(
    defineTool({
      name: 'zotero_item_details',
      description:
        '读取条目的完整信息：Zotero 原始字段（作者、年份、期刊、卷期页、标签、所属收藏夹）' +
        '加上插件附加信息（摘要字符数、AI 简记、作者关键词、机构/国家数量、期刊 IF/分区/Top、引文计数）。' +
        '括号里的计数为 null 表示"插件还没抓到/缓存里没有"，不是 0。',
      parameters: {
        itemKeys: { type: 'string', required: true, description: '一个或多个条目键，逗号分隔（最多 100）。' },
        libraryId: { type: 'number', description: '文库 ID，默认 1。' },
      },
      output: { schema: DETAILS_SCHEMA, render: (_args, value) => textBlock(renderDetails(value)) },
      execute: async (args) => {
        const keys = requireKeys(args.itemKeys).slice(0, 100)
        const { client } = await connectZotero(env)
        return client.callTool('get_item_details', { items: itemRefs(args.libraryId, keys) })
      },
      timeoutMs: 60_000,
    }),
  )

  // ---- 收藏夹 ---------------------------------------------------------
  ctx.tools.register(
    defineTool({
      name: 'zotero_collections',
      description:
        '列出文库里的收藏夹：collectionKey、名称、上级收藏夹与成员数。' +
        '要把文献加入某个收藏夹时，先用它拿到 collectionKey。',
      parameters: {
        libraryId: { type: 'number', description: '文库 ID，默认 1。' },
      },
      output: { schema: DETAILS_SCHEMA, render: (_args, value) => textBlock(renderCollections(value)) },
      execute: async (args) => {
        const { client } = await connectZotero(env)
        const payload = Number.isInteger(args.libraryId) && args.libraryId > 0 ? { libraryId: args.libraryId } : {}
        return client.callTool('list_collections', payload)
      },
      timeoutMs: 60_000,
    }),
  )

  // ---- 引文网络 -------------------------------------------------------
  ctx.tools.register(
    defineTool({
      name: 'zotero_citation_network',
      description:
        '读取插件已保存的引文网络：references（这篇引用的文献）或 citations（引用这篇的文献）。' +
        '返回各来源报告的总计数与 DOI 邻居列表；coverage.exhausted=false 表示列表没抓全，' +
        '此时列表长度不能当总计数用。没缓存会返回 not_found——那说明插件还没补这一项，不是"没有引文"。',
      parameters: {
        itemKey: { type: 'string', required: true, description: '条目键。' },
        direction: { type: 'string', required: true, description: 'references 或 citations。' },
        limit: { type: 'number', description: '本页返回条数，默认 50，最大 200。' },
        cursor: { type: 'string', description: '上一页返回的 nextCursor；省略表示第一页。' },
        libraryId: { type: 'number', description: '文库 ID，默认 1。' },
      },
      output: { schema: DETAILS_SCHEMA, render: (_args, value) => textBlock(renderNetwork(value)) },
      execute: async (args) => {
        const key = requireKeys(args.itemKey)[0]
        const direction = String(args.direction ?? '').trim()
        if (direction !== 'references' && direction !== 'citations') {
          throw new Error('direction 只能是 references 或 citations。')
        }
        const { client } = await connectZotero(env)
        const payload = {
          item: itemRefs(args.libraryId, [key])[0],
          direction,
          limit: clampInt(args.limit, 50, 1, 200),
        }
        if (args.cursor) payload.cursor = String(args.cursor)
        return client.callTool('get_citation_network', payload)
      },
      timeoutMs: 120_000,
    }),
  )

  // ---- 推荐 -----------------------------------------------------------
  ctx.tools.register(
    defineTool({
      name: 'zotero_recommend_items',
      description:
        '用插件的推荐服务找相关文献：以收藏夹（可含子收藏夹）或种子文献为起点，' +
        '按引用关系、被引、期刊指标与 Top 排序，返回候选的 DOI/题名/年份/期刊、排序分与理由事实。' +
        '结果只是候选，不会自动入库；要入库用 zotero_add_to_collection。',
      parameters: {
        collectionKey: { type: 'string', description: '以该收藏夹为起点；与 seedItemKeys 至少给一个。' },
        seedItemKeys: { type: 'string', description: '以这些条目为种子，逗号分隔；与 collectionKey 至少给一个。' },
        includeSubcollections: { type: 'boolean', description: '收藏夹模式是否包含子收藏夹，默认 false。' },
        maxCandidates: { type: 'number', description: '候选数上限，默认 20，最大 100。' },
        includeMetadata: {
          type: 'boolean',
          description:
            '是否为每个候选按 DOI 抓公开摘要与主题概念（Crossref → OpenAlex）。**默认开启**；传 false 可关掉。' +
            '开启时每个候选多 1–2 次请求、整体慢二十几秒，换来能判断相关性的摘要而不是只看标题。缺失项如实标 null，不猜。',
        },
        libraryId: { type: 'number', description: '文库 ID，默认 1。' },
      },
      output: { schema: DETAILS_SCHEMA, render: (_args, value) => textBlock(renderRecommendations(value)) },
      execute: async (args) => {
        const seeds = splitItemKeys(args.seedItemKeys).slice(0, 50)
        const collection = args.collectionKey
          ? requireCollection(args.libraryId, args.collectionKey)
          : null
        if (!collection && seeds.length === 0) {
          throw new Error('collectionKey 与 seedItemKeys 至少要提供一个。')
        }
        const { client } = await connect(env, TOOL_TIMEOUTS.recommend)
        const payload = { maxCandidates: clampInt(args.maxCandidates, 20, 1, 100) }
        if (collection) {
          payload.collection = collection
          payload.includeSubcollections = args.includeSubcollections === true
        }
        if (seeds.length) payload.seeds = itemRefs(args.libraryId, seeds)
        const envelope = await client.callTool('recommend_items', payload)
        // 默认补公开元数据：只给标题时判不了相关性（高被引≠本节相关）。
        if (args.includeMetadata === false) return envelope

        // 只对候选补公开元数据：候选还没进文库，Zotero 端读不到它们的摘要。
        const rows = envelope?.value?.items ?? []
        const dois = rows.map((row) => row.work?.doi ?? null)
        const enriched = await enrichCandidates(dois, { fetchImpl: env.__fetch })
        rows.forEach((row, index) => {
          const extra = enriched[index]
          if (!extra) return
          row.work = {
            ...(row.work ?? {}),
            abstractHead: extra.abstract,
            topics: extra.topics,
            citedBy: extra.citedBy ?? row.work?.citedBy ?? null,
            metadataMissing: extra.missing,
            metadataSources: extra.sources,
          }
        })
        return envelope
      },
      timeoutMs: 300_000,
    }),
  )

  // ---- 加入收藏夹 -----------------------------------------------------
  ctx.tools.register(
    defineTool({
      name: 'zotero_add_to_collection',
      description:
        '把文献加入指定收藏夹（写入）。给 itemKey 时只增加成员关系——条目已在夹内返回 already_present；' +
        '给 doi 时按 DOI 查重，不存在才新建条目，已存在则 linked_existing。' +
        '返回 status、条目键与撤销令牌。' +
        WRITE_TIP,
      parameters: {
        collectionKey: { type: 'string', required: true, description: '目标收藏夹键。' },
        itemKey: { type: 'string', description: '库里已有条目的键；给了就不需要 doi。' },
        doi: { type: 'string', description: '库里没有的文献，用 DOI 新建（推荐来源自带 DOI）。' },
        title: { type: 'string', description: '配合 doi 使用；只有题名时不会入库（缺强标识）。' },
        libraryId: { type: 'number', description: '文库 ID，默认 1。' },
      },
      output: { schema: DETAILS_SCHEMA, render: (_args, value) => textBlock(renderAdd(value)) },
      execute: async (args) => {
        const target = requireCollection(args.libraryId, args.collectionKey)
        const itemKey = typeof args.itemKey === 'string' ? args.itemKey.trim() : ''
        const doi = typeof args.doi === 'string' ? args.doi.trim() : ''
        const title = typeof args.title === 'string' ? args.title.trim() : ''
        if (!itemKey && !doi && !title) throw new Error('itemKey、doi、title 至少要给一个。')
        const payload = { target }
        if (itemKey) payload.item = itemRefs(args.libraryId, [itemKey])[0]
        if (doi) payload.doi = doi
        if (title) payload.title = title
        const { client } = await connectZotero(env)
        return client.callTool('add_to_collection', payload)
      },
      timeoutMs: 120_000,
    }),
  )

  // ---- 移出收藏夹 -----------------------------------------------------
  ctx.tools.register(
    defineTool({
      name: 'zotero_remove_from_collection',
      description:
        '把条目从指定收藏夹移出（写入，可批量）。只解除归档关系，**不删除条目本身**；' +
        '本来不在该收藏夹的条目返回 not_present。返回 status、移出条目列表与撤销令牌。' +
        WRITE_TIP,
      parameters: {
        collectionKey: { type: 'string', required: true, description: '目标收藏夹键。' },
        itemKeys: { type: 'string', required: true, description: '要移出的条目键，逗号分隔（最多 200 个）。' },
        libraryId: { type: 'number', description: '文库 ID，默认 1。' },
      },
      output: { schema: DETAILS_SCHEMA, render: (_args, value) => textBlock(renderRemove(value)) },
      execute: async (args) => {
        const target = requireCollection(args.libraryId, args.collectionKey)
        const keys = splitItemKeys(args.itemKeys).slice(0, 200)
        if (!keys.length) throw new Error('itemKeys 至少要给一个条目键。')
        const items = itemRefs(args.libraryId, keys)
        const { client } = await connectZotero(env)
        return client.callTool('remove_from_collection', { target, items })
      },
      timeoutMs: 120_000,
    }),
  )
}

/* ----------------------------- 渲染 ----------------------------- */

function renderConnect(value) {
  const lines = []
  if (!value.endpointOk) {
    lines.push(`端点不可用：${value.endpointReason}`)
  } else {
    lines.push(`端点：${value.endpointFile}`)
  }
  if (!value.credentialsOk) lines.push(`凭据不可用：${value.credentialsReason}`)
  if (value.info) {
    const info = value.info
    lines.push(
      `插件 ${info.pluginVersion} · 协议 ${info.protocolVersion} · 契约 ${info.contractsVersion} · 实例 ${info.instanceId}`,
    )
    lines.push(`客户端 ${info.clientId} · 就绪 ${value.ready === true ? '是' : '否'}`)
    lines.push(`权限：${(value.permissions ?? []).join('、') || '无'}`)
    const tools = value.tools ?? []
    lines.push(`可用工具 ${tools.length} 个：${tools.join('、')}`)
    if (!tools.includes('get_citation_network')) {
      lines.push('注意：当前插件的 MCP 还没有引文网络/推荐工具，需要安装新版插件（0.5.0+）。')
    }
    if (!(value.permissions ?? []).includes('write_collection')) {
      lines.push('注意：当前客户端没有 write_collection 权限，无法加入收藏夹；请在 Zotero 里重新配对。')
    }
  }
  return lines.join('\n')
}

function renderSearch(value) {
  const status = summarize(value)
  const rows = value?.value?.items ?? []
  if (status.startsWith('状态：success') && rows.length === 0) {
    return `${status}\n没有匹配的文献条目。可以换关键词，或省略 text 浏览整个收藏夹。`
  }
  const lines = [status, `命中 ${rows.length} 条`]
  for (const row of rows) {
    lines.push(`- ${row.itemKey}（文库 ${row.libraryId}）`)
  }
  if (value?.value?.nextCursor) lines.push(`下一页游标：${value.value.nextCursor}`)
  return lines.join('\n')
}

function renderDetails(value) {
  const status = summarize(value)
  const rows = value?.value?.items ?? []
  const lines = [status, `返回 ${rows.length} 条`]
  for (const row of rows) {
    const authors = (row.authors ?? [])
      .map((author) => author.name || [author.firstName, author.lastName].filter(Boolean).join(' '))
      .filter(Boolean)
      .join(', ')
    const extras = row.extras ?? {}
    const metrics = extras.metrics
    const citations = extras.citations
    lines.push('')
    lines.push(`${row.itemKey} · ${row.title ?? '（无题名）'}`)
    lines.push(`  类型 ${row.itemType} · ${row.year ?? '年份未知'} · ${row.journal?.title ?? '期刊未知'}`)
    if (authors) lines.push(`  作者：${authors}`)
    if (row.doi) lines.push(`  DOI：${row.doi}`)
    lines.push(
      `  摘要 ${extras.abstractCharacters ?? 0} 字 · 全文${row.missing?.fulltext ? '缺' : '有'} · 简记${extras.hasNote ? '有' : '无'}` +
        `${extras.note ? `（${extras.note}）` : ''}`,
    )
    if ((extras.keywords ?? []).length) lines.push(`  关键词：${extras.keywords.join('、')}`)
    if (metrics) {
      lines.push(
        `  期刊指标：IF ${metrics.impactFactor ?? '未知'} · 分区 ${metrics.quartile ?? '未知'} · ` +
          `Top ${metrics.top === null ? '未知' : metrics.top ? '是' : '否'} · 更新 ${metrics.updatedAt ?? '未知'}`,
      )
    } else {
      lines.push('  期刊指标：缓存里没有（补全期刊信息后再看）')
    }
    if (citations) {
      lines.push(`  引文：被引 ${citations.citing ?? '未知'} · 参考文献 ${citations.references ?? '未知'}`)
    }
    lines.push(
      `  机构 ${extras.affiliationInstitutionCount ?? 0} 个 · 国家 ${extras.affiliationCountryCount ?? 0} 个`,
    )
    if ((row.collections ?? []).length) {
      lines.push(`  收藏夹：${row.collections.map((entry) => entry.collectionKey).join('、')}`)
    }
    if ((row.tags ?? []).length) lines.push(`  标签：${row.tags.join('、')}`)
  }
  return lines.join('\n')
}

function renderCollections(value) {
  const status = summarize(value)
  const rows = value?.value?.items ?? []
  const lines = [status, `收藏夹 ${rows.length} 个`]
  for (const row of rows) {
    const parent = row.parentCollectionKey ? ` · 上级 ${row.parentCollectionKey}` : ''
    const count = row.itemCount === null ? '成员数未知' : `${row.itemCount} 条`
    lines.push(`- ${row.name} [${row.collectionKey}]（文库 ${row.libraryId} · ${count}${parent}）`)
  }
  return lines.join('\n')
}

function renderNetwork(value) {
  const status = summarize(value)
  const graph = value?.value ?? {}
  const counts = (graph.counts ?? [])
    .map((entry) => `${entry.provider} ${entry.count ?? '未提供'}`)
    .join('、')
  const coverage = (graph.coverage ?? [])
    .map((entry) => `${entry.provider} 已取 ${entry.fetched}${entry.exhausted ? '（已抓全）' : '（未抓全）'}`)
    .join('、')
  const lines = [
    status,
    `方向 ${graph.direction ?? '未知'} · 总计数 ${counts || '无来源计数'}`,
    coverage ? `覆盖：${coverage}` : '',
    `本页邻居 ${(graph.neighbors ?? []).length} 条`,
  ].filter(Boolean)
  for (const row of graph.neighbors ?? []) {
    const doi = row.doi ?? '（无 DOI）'
    lines.push(`- ${doi} · ${row.title ?? '（无题名）'} · ${row.year ?? ''} ${row.journalTitle ?? ''}`.trim())
  }
  if (graph.nextCursor) lines.push(`下一页游标：${graph.nextCursor}`)
  return lines.join('\n')
}

function renderRecommendations(value) {
  const status = summarize(value)
  const rows = value?.value?.items ?? []
  const lines = [status, `候选 ${rows.length} 条`]
  for (const row of rows) {
    const work = row.work ?? {}
    lines.push(
      `- #${row.rank} ${work.doi ?? '（无 DOI）'} · ${work.title ?? '（无题名）'} · ${work.year ?? ''} ${work.journalTitle ?? ''}`.trim(),
    )
    lines.push(`  分数 ${row.score ?? '未计算'} · 理由 ${(row.reasons ?? []).join('、') || '无'}`)
    if (work.citedBy !== null && work.citedBy !== undefined) lines.push(`  被引 ${work.citedBy}`)
    if ((work.topics ?? []).length) lines.push(`  主题：${work.topics.join(' / ')}`)
    if (work.abstractHead) lines.push(`  摘要：${String(work.abstractHead).slice(0, 320)}${work.abstractHead.length > 320 ? '…' : ''}`)
    if ((work.metadataMissing ?? []).length) lines.push(`  元数据缺失：${work.metadataMissing.join('、')}`)
    if ((row.missingData ?? []).length) lines.push(`  缺失数据：${row.missingData.join('、')}`)
    if (row.item) lines.push(`  已在库：${row.item.itemKey}`)
  }
  if (rows.length) {
    lines.push('')
    lines.push('要加入收藏夹，用 zotero_add_to_collection：已在库的传 itemKey，未入库的传 doi。')
  }
  return lines.join('\n')
}

function renderRemove(value) {
  const status = value?.status ?? 'unknown'
  const keys = Array.isArray(value?.items) ? value.items.map((item) => item.itemKey).filter(Boolean) : []
  const lines = [`状态：${status}`]
  if (keys.length) lines.push(`已移出：${keys.join('、')}`)
  if (value?.reason) lines.push(`原因：${value.reason}`)
  if (value?.undoToken) lines.push(`撤销令牌：${value.undoToken}`)
  return lines.join('\n')
}

function renderAdd(value) {
  const status = summarize(value)
  const result = value?.value ?? {}
  const lines = [status, `结果：${result.status ?? '未知'}`]
  if (result.item) lines.push(`条目：${result.item.itemKey}（文库 ${result.item.libraryId}）`)
  if (result.reason) lines.push(`说明：${result.reason}`)
  if (result.undoToken) lines.push(`撤销令牌：${result.undoToken}`)
  return lines.join('\n')
}
