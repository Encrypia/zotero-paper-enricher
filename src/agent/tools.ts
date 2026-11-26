import type {
  AgentCapabilities,
  AgentClientIdentity,
  AgentFutureToolName,
  AgentToolName,
} from '../contracts/agent.js';
import { AGENT_FUTURE_TOOL_NAMES, AGENT_TOOL_NAMES } from '../contracts/agent.js';
import type { ProviderError } from '../contracts/errors.js';
import type { JobContext } from '../contracts/jobs.js';
import type { ProviderResult } from '../contracts/results.js';
import type { Provenance } from '../contracts/provenance.js';
import type { OutcomeStatus } from '../contracts/status.js';
import { invalidRequest, notReady } from './errors.js';
import { materialInteger } from './material.js';
import type { AgentRuntimeSurface } from './surface.js';
import type { AgentLimits } from './types.js';
import {
  isRecord,
  optionalBoolean,
  optionalString,
  parseActivityQuery,
  parseCollectionRef,
  parseEnrichmentRequest,
  parseItemRefs,
  parseItemRef,
  requireRecord,
} from './validation.js';

/**
 * MCP / JSON-RPC 工具定义与调用适配。
 *
 * 这里只做协议层映射：参数解析 → 调用能力面 → 统一结果信封。
 * 未实现的后续能力（revert_operation）必须
 * 出现在 get_capabilities 的 tools 里并标 `available:false`，且不在 tools/list 中暴露为可调用。
 */

export interface AgentToolEnvelope {
  status: OutcomeStatus;
  value: unknown;
  error: ProviderError | null;
  note: string | null;
  provenance: Provenance | null;
}

export interface AgentToolDefinition {
  name: AgentToolName | AgentFutureToolName;
  implemented: boolean;
  description: string;
  inputSchema: Record<string, unknown>;
  /** 是否可能触发写入；协议层据此决定审计失败是否阻止。 */
  mutating: boolean;
}

const ITEM_REF_SCHEMA = {
  type: 'object',
  properties: {
    libraryId: { type: 'integer', minimum: 1, description: 'Zotero libraryID' },
    itemKey: { type: 'string', description: 'Zotero item key（不是数值 itemID）' },
  },
  required: ['libraryId', 'itemKey'],
  additionalProperties: false,
} as const;

const COLLECTION_REF_SCHEMA = {
  type: 'object',
  properties: {
    libraryId: { type: 'integer', minimum: 1 },
    collectionKey: { type: 'string' },
  },
  required: ['libraryId', 'collectionKey'],
  additionalProperties: false,
} as const;

export const AGENT_TOOL_DEFINITIONS: readonly AgentToolDefinition[] = [
  {
    name: 'get_capabilities',
    implemented: true,
    mutating: false,
    description:
      '返回插件/协议/契约版本、实例标识、就绪状态、工具清单与当前授权范围。未就绪或未授权能力会显式标注。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'get_selection',
    implemented: true,
    mutating: false,
    description:
      '返回固定选择快照（仅文献条目，排除笔记/附件/网页/已删除/订阅/占位条目，并给出 ignoredCount）。不传 snapshotId 时新建快照；快照 10 分钟过期，过期后不会静默重读选择。',
    inputSchema: {
      type: 'object',
      properties: {
        snapshotId: { type: 'string', description: '已有快照编号；省略时新建' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'search_items',
    implemented: true,
    mutating: false,
    description:
      '按题名/DOI 文本、收藏夹或缺失字段检索文献条目，游标分页；非文献条目不会返回。',
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', maxLength: 200 },
        collection: COLLECTION_REF_SCHEMA,
        missingField: { type: 'string', enum: ['abstract', 'doi', 'title', 'year', 'fulltext'] },
        limit: { type: 'integer', minimum: 1, maximum: 200 },
        cursor: { type: 'string', description: '上一页返回的 nextCursor' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'get_items',
    implemented: true,
    mutating: false,
    description: '按 libraryId + itemKey 批量读取文献题名与 DOI；不存在的条目会说明差异。作者机构与国家请使用 get_affiliations，不要用学位授予单位推断。',
    inputSchema: {
      type: 'object',
      properties: {
        items: { type: 'array', minItems: 1, maxItems: 100, items: ITEM_REF_SCHEMA },
      },
      required: ['items'],
      additionalProperties: false,
    },
  },
  {
    name: 'get_note',
    implemented: true,
    mutating: false,
    description:
      '只读：按 libraryId + itemKey 批量读取插件已生成的 AI 简记与一句 remark。包含 AI 生成版与用户编辑版；从未生成时 variants 为空、hasNote=false。**不会触发生成**——生成需要插件自己的 AI Key，由用户在 Zotero 里发起。',
    inputSchema: {
      type: 'object',
      properties: {
        items: { type: 'array', minItems: 1, maxItems: 100, items: ITEM_REF_SCHEMA },
      },
      required: ['items'],
      additionalProperties: false,
    },
  },
  {
    name: 'get_affiliations',
    implemented: true,
    mutating: false,
    description: '只读插件已保存的论文作者机构与国家（机构词条），返回机构名称、ROR、国家、来源证据及人工编辑状态；不是学位论文的 university 授予单位。未保存时 affiliation=null、hasAffiliation=false，不代表论文没有机构；不抓取、不调用 AI、不写文库。',
    inputSchema: {
      type: 'object',
      properties: { items: { type: 'array', minItems: 1, maxItems: 100, items: ITEM_REF_SCHEMA } },
      required: ['items'],
      additionalProperties: false,
    },
  },
  {
    name: 'start_enrichment',
    implemented: true,
    mutating: true,
    description:
      '对固定快照或显式条目提交补缺任务，立即返回 jobId。唯一策略是 fill_missing（只填空值，不覆盖）。dryRun=true 只计算范围，不发请求、不写入。requestId 与 clientId、实例共同构成幂等键：同键同内容返回原任务，同键不同内容报 conflict。',
    inputSchema: {
      type: 'object',
      properties: {
        requestId: { type: 'string', description: '客户端生成的幂等标识' },
        snapshotId: { type: 'string' },
        items: { type: 'array', minItems: 1, maxItems: 200, items: ITEM_REF_SCHEMA },
        fields: { type: 'array', minItems: 1, items: { type: 'string', enum: ['abstract', 'fulltext', 'metrics'] } },
        strategy: { type: 'string', enum: ['fill_missing'], default: 'fill_missing' },
        dryRun: { type: 'boolean', default: false },
      },
      required: ['requestId', 'fields'],
      additionalProperties: false,
    },
  },
  {
    name: 'get_job',
    implemented: true,
    mutating: false,
    description: '读取任务进度、逐项结果、可重试失败数与中断信息。断连不等于取消，超时不等于写入失败。',
    inputSchema: {
      type: 'object',
      properties: { jobId: { type: 'string' } },
      required: ['jobId'],
      additionalProperties: false,
    },
  },
  {
    name: 'cancel_job',
    implemented: true,
    mutating: true,
    description: '取消仍在进行的任务。取消只停止后续处理，不回滚已写入字段。',
    inputSchema: {
      type: 'object',
      properties: { jobId: { type: 'string' } },
      required: ['jobId'],
      additionalProperties: false,
    },
  },
  {
    name: 'retry_failed',
    implemented: true,
    mutating: true,
    description: '仅重试可重试的失败条目（身份不匹配等不重试）；返回新的 jobId。',
    inputSchema: {
      type: 'object',
      properties: { jobId: { type: 'string' } },
      required: ['jobId'],
      additionalProperties: false,
    },
  },
  {
    name: 'query_activity',
    implemented: true,
    mutating: false,
    description:
      '按任务/操作/文献/时间查询审计事件（与用户界面同一份数据），游标分页；只返回当前客户端的记录，内容已脱敏。',
    inputSchema: {
      type: 'object',
      properties: {
        jobId: { type: 'string' },
        operationId: { type: 'string' },
        item: ITEM_REF_SCHEMA,
        since: { type: 'string', description: 'ISO 8601 时间（不接受仅有年份）' },
        until: { type: 'string' },
        kinds: {
          type: 'array',
          items: {
            type: 'string',
            enum: [
              'request_accepted',
              'request_rejected',
              'provider_attempt',
              'item_skipped',
              'item_changed',
              'job_finished',
            ],
          },
        },
        limit: { type: 'integer', minimum: 1, maximum: 200 },
        cursor: { type: 'string' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'get_changes',
    implemented: true,
    mutating: false,
    description:
      '查询实际变更记录（字段、写前/写后哈希、撤销令牌引用、操作编号），游标分页；与用户界面共用同一份数据。',
    inputSchema: {
      type: 'object',
      properties: {
        jobId: { type: 'string' },
        operationId: { type: 'string' },
        item: ITEM_REF_SCHEMA,
        since: { type: 'string' },
        until: { type: 'string' },
        limit: { type: 'integer', minimum: 1, maximum: 200 },
        cursor: { type: 'string' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'get_abstract',
    implemented: true,
    mutating: false,
    description: '只读现有摘要和来源，不触发补全或 AI。maxCharacters 默认 20000、最多 50000；截断明确返回 partial。',
    inputSchema: { type: 'object', properties: { item: ITEM_REF_SCHEMA, maxCharacters: { type: 'integer', minimum: 1, maximum: 50000, default: 20000 } }, required: ['item'], additionalProperties: false },
  },
  {
    name: 'get_text_chunks',
    implemented: true,
    mutating: false,
    description: '只读已有本地 PDF 文本片段及证据定位；无可靠页码时使用片段定位。不下载或调用 AI。支持 startFragment 偏移；响应明确标记截断和来源不完整。',
    inputSchema: { type: 'object', properties: { item: ITEM_REF_SCHEMA, maxPages: { type: 'integer', minimum: 1, maximum: 20, default: 5 }, startFragment: { type: 'integer', minimum: 0, default: 0 }, maxFragments: { type: 'integer', minimum: 1, maximum: 40, default: 10 }, maxCharacters: { type: 'integer', minimum: 1, maximum: 20000, default: 12000 } }, required: ['item'], additionalProperties: false },
  },
  {
    name: 'get_item_details',
    implemented: true,
    mutating: false,
    description:
      '只读：按 libraryId + itemKey 批量返回 Zotero 原始字段（作者、年份、期刊、标签、所属收藏夹）与插件附加信息（简记、作者关键词、机构、期刊指标、引文计数）。不抓取、不调用 AI、不写入。',
    inputSchema: {
      type: 'object',
      properties: { items: { type: 'array', minItems: 1, maxItems: 100, items: ITEM_REF_SCHEMA } },
      required: ['items'],
      additionalProperties: false,
    },
  },
  {
    name: 'list_collections',
    implemented: true,
    mutating: false,
    description:
      '只读：列出文库中的收藏夹（libraryId + collectionKey + 名称 + 上级收藏夹 + 成员数）。省略 libraryId 时使用主文库；成员数无法统计时为 null，不写 0。',
    inputSchema: {
      type: 'object',
      properties: { libraryId: { type: 'integer', minimum: 1 } },
      additionalProperties: false,
    },
  },
  {
    name: 'get_citation_network',
    implemented: true,
    mutating: false,
    description:
      '只读：读取插件已保存的引文网络（references 或 citations），返回各来源报告的总计数、DOI 邻居列表与覆盖状态。未缓存时返回 not_found，不自行抓取。coverage.exhausted=false 表示列表尚未抓全，不能把列表长度当总计数。',
    inputSchema: {
      type: 'object',
      properties: {
        item: ITEM_REF_SCHEMA,
        direction: { type: 'string', enum: ['references', 'citations'] },
        limit: { type: 'integer', minimum: 1, maximum: 200, default: 50 },
        cursor: { type: 'string' },
      },
      required: ['item', 'direction'],
      additionalProperties: false,
    },
  },
  {
    name: 'recommend_items',
    implemented: true,
    mutating: false,
    description:
      '只读：按收藏夹（可含子收藏夹）或种子文献调用插件推荐服务，返回候选的 DOI、题名、年份、期刊、排序分与理由事实。不会自动加入文库；要加入请用 add_to_collection。',
    inputSchema: {
      type: 'object',
      properties: {
        collection: COLLECTION_REF_SCHEMA,
        includeSubcollections: { type: 'boolean', default: false },
        seeds: { type: 'array', maxItems: 50, items: ITEM_REF_SCHEMA },
        maxCandidates: { type: 'integer', minimum: 1, maximum: 100, default: 20 },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'add_to_collection',
    implemented: true,
    mutating: true,
    description:
      '写入：把文献加入指定收藏夹。给 item 时只增加成员关系（已在夹内返回 already_present）；给 doi/title 时按身份查重，必要时新建条目。返回 status 与撤销令牌；拒绝或失败给出 reason。',
    inputSchema: {
      type: 'object',
      properties: {
        target: COLLECTION_REF_SCHEMA,
        item: ITEM_REF_SCHEMA,
        doi: { type: 'string' },
        title: { type: 'string' },
      },
      required: ['target'],
      additionalProperties: false,
    },
  },
  {
    name: 'remove_from_collection',
    implemented: true,
    mutating: true,
    description:
      '写入：把条目从指定收藏夹移出（可批量），只解除归档关系，不删除条目本身。返回 status、移出条目列表与撤销令牌；本来不在该收藏夹返回 not_present。',
    inputSchema: {
      type: 'object',
      properties: {
        target: COLLECTION_REF_SCHEMA,
        items: { type: 'array', items: ITEM_REF_SCHEMA, minItems: 1, maxItems: 200 },
      },
      required: ['target', 'items'],
      additionalProperties: false,
    },
  },
  {
    name: 'refresh_item_metadata',
    implemented: true,
    mutating: true,
    description:
      '写入：回填条目的书目字段（题名/期刊/ISSN/年份/卷期页/作者），用于修复"按 DOI 新建时只有题名+DOI"的瘦条目。' +
      '只写空值，已有内容一律跳过，可整批执行且幂等；逐条返回写了什么、跳过了什么。',
    inputSchema: {
      type: 'object',
      properties: {
        items: { type: 'array', items: ITEM_REF_SCHEMA, minItems: 1 },
      },
      required: ['items'],
      additionalProperties: false,
    },
  },
  {
    name: 'revert_operation',
    implemented: false,
    mutating: true,
    description: '（后续版本）受控撤销本插件写入；当前值不一致时报冲突；首版不可用。',
    inputSchema: { type: 'object', properties: { operationId: { type: 'string' } } },
  },
];

export const IMPLEMENTED_TOOL_DEFINITIONS: readonly AgentToolDefinition[] = AGENT_TOOL_DEFINITIONS.filter(
  (definition) => definition.implemented,
);

export function toolDefinition(name: string): AgentToolDefinition | null {
  return AGENT_TOOL_DEFINITIONS.find((definition) => definition.name === name) ?? null;
}

export function isImplementedToolName(name: string): name is AgentToolName {
  return (AGENT_TOOL_NAMES as readonly string[]).includes(name);
}

export function isFutureToolName(name: string): name is AgentFutureToolName {
  return (AGENT_FUTURE_TOOL_NAMES as readonly string[]).includes(name);
}

export interface AgentToolInvocation {
  surface: AgentRuntimeSurface;
  client: AgentClientIdentity;
  limits: AgentLimits;
  jobContext: JobContext;
}

function envelopeFromResult<T>(result: ProviderResult<T>): AgentToolEnvelope {
  return {
    status: result.status,
    value: result.value,
    error: result.error,
    note: result.note,
    provenance: result.provenance,
  };
}

function envelopeFromValue(value: unknown): AgentToolEnvelope {
  return { status: 'success', value, error: null, note: null, provenance: null };
}

function requireString(value: unknown, label: string): string {
  const text = optionalString(value, label, 128);
  if (!text) throw invalidRequest(`${label} 不能为空`);
  return text;
}

/** 调用一个工具；协议错误以 AgentRequestError 抛出，由 JSON-RPC 层包装成 AgentError。 */
export async function invokeAgentTool(
  invocation: AgentToolInvocation,
  name: string,
  params: unknown,
): Promise<AgentToolEnvelope> {
  const definition = toolDefinition(name);
  if (!definition) {
    throw invalidRequest(`未知工具 ${name}`, { tool: name });
  }
  if (!definition.implemented) {
    throw notReady(`工具 ${name} 首版不可用`, { tool: name });
  }
  const { surface, client, limits, jobContext } = invocation;
  const args = isRecord(params) ? params : {};

  switch (definition.name) {
    case 'get_abstract':
      return envelopeFromResult(await surface.getAbstract(client, parseItemRef(args.item), materialInteger(args.maxCharacters, 'maxCharacters', 20000, 1, 50000), jobContext));
    case 'get_text_chunks':
      return envelopeFromResult(await surface.getTextChunks(client, parseItemRef(args.item), {
        maxPages: materialInteger(args.maxPages, 'maxPages', 5, 1, 20),
        startFragment: materialInteger(args.startFragment, 'startFragment', 0, 0, 1000000),
        maxFragments: materialInteger(args.maxFragments, 'maxFragments', 10, 1, 40),
        maxCharacters: materialInteger(args.maxCharacters, 'maxCharacters', 12000, 1, 20000),
      }, jobContext));
    case 'get_capabilities': {
      const capabilities: AgentCapabilities = await surface.capabilities(client, jobContext);
      return envelopeFromValue(capabilities);
    }
    case 'get_selection': {
      const snapshotId = optionalString(args.snapshotId, 'snapshotId', 128);
      return envelopeFromResult(await surface.getSelection(client, snapshotId, jobContext));
    }
    case 'search_items': {
      const limitValue = args.limit;
      if (limitValue !== null && limitValue !== undefined && typeof limitValue !== 'number') {
        throw invalidRequest('limit 必须是数字');
      }
      return envelopeFromResult(
        await surface.searchItemsPage(
          client,
          {
            text: optionalString(args.text, 'text', 200),
            collection: parseCollectionRef(args.collection),
            missingField: optionalString(args.missingField, 'missingField', 32),
            limit: typeof limitValue === 'number' ? limitValue : 50,
            cursor: optionalString(args.cursor, 'cursor', 200),
          },
          jobContext,
        ),
      );
    }
    case 'get_items': {
      const refs = parseItemRefs(args.items, { max: limits.maxItemsPerLookup });
      return envelopeFromResult(await surface.getItems(client, refs, jobContext));
    }
    case 'get_note': {
      const refs = parseItemRefs(args.items, { max: limits.maxItemsPerLookup });
      return envelopeFromResult(await surface.getNote(client, refs, jobContext));
    }
    case 'get_affiliations': {
      const refs = parseItemRefs(args.items, { max: limits.maxItemsPerLookup });
      return envelopeFromResult(await surface.getAffiliations(client, refs, jobContext));
    }
    case 'get_item_details': {
      const refs = parseItemRefs(args.items, { max: limits.maxItemsPerLookup });
      return envelopeFromResult(await surface.getItemDetails(client, refs, jobContext));
    }
    case 'list_collections': {
      const raw = args.libraryId;
      if (raw !== null && raw !== undefined && (typeof raw !== 'number' || !Number.isInteger(raw) || raw <= 0)) {
        throw invalidRequest('libraryId 必须是正整数');
      }
      return envelopeFromResult(
        await surface.listCollections(client, typeof raw === 'number' ? raw : null, jobContext),
      );
    }
    case 'get_citation_network': {
      const direction = args.direction;
      if (direction !== 'references' && direction !== 'citations') {
        throw invalidRequest('direction 只支持 references 或 citations');
      }
      return envelopeFromResult(
        await surface.getCitationNetwork(
          client,
          parseItemRef(args.item),
          direction,
          materialInteger(args.limit, 'limit', 50, 1, 200),
          optionalString(args.cursor, 'cursor', 200),
          jobContext,
        ),
      );
    }
    case 'recommend_items': {
      const collection = parseCollectionRef(args.collection);
      const seeds = args.seeds === null || args.seeds === undefined
        ? []
        : parseItemRefs(args.seeds, { max: 50 });
      if (!collection && seeds.length === 0) {
        throw invalidRequest('seeds 与 collection 至少要提供一项');
      }
      return envelopeFromResult(
        await surface.recommendItems(
          client,
          {
            collection,
            includeSubcollections: optionalBoolean(args.includeSubcollections, 'includeSubcollections', false),
            seedItems: seeds,
            maxCandidates: materialInteger(args.maxCandidates, 'maxCandidates', 20, 1, 100),
          },
          jobContext,
        ),
      );
    }
    case 'add_to_collection': {
      const target = parseCollectionRef(args.target);
      if (!target) throw invalidRequest('target 必须是 libraryId + collectionKey');
      const item = args.item === null || args.item === undefined ? null : parseItemRef(args.item);
      const doi = optionalString(args.doi, 'doi', 300);
      const title = optionalString(args.title, 'title', 500);
      if (!item && !doi && !title) throw invalidRequest('item、doi、title 至少要提供一项');
      return envelopeFromResult(
        await surface.addToCollection(client, { target, item, doi, title }, jobContext),
      );
    }
    case 'remove_from_collection': {
      const target = parseCollectionRef(args.target);
      if (!target) throw invalidRequest('target 必须包含 libraryId + collectionKey');
      const raw = args.items;
      if (!Array.isArray(raw) || raw.length === 0) throw invalidRequest('items 至少要提供一个条目');
      const items = raw.map((entry) => {
        const ref = parseItemRef(entry);
        if (!ref) throw invalidRequest('items 里每个条目都必须包含 libraryId + itemKey');
        return ref;
      });
      return envelopeFromResult(await surface.removeFromCollection(client, { target, items }, jobContext));
    }
    case 'refresh_item_metadata': {
      const raw = args.items;
      if (!Array.isArray(raw) || raw.length === 0) throw invalidRequest('items 至少要有一个条目');
      const items = raw.map((entry) => {
        const ref = parseItemRef(entry);
        if (!ref) throw invalidRequest('items 里的每一项都必须是 libraryId + itemKey');
        return ref;
      });
      return envelopeFromResult(await surface.refreshItemMetadata(client, items, jobContext));
    }
    case 'start_enrichment': {
      const request = parseEnrichmentRequest(args);
      return envelopeFromResult(await surface.startEnrichment(client, request, jobContext));
    }
    case 'get_job': {
      const jobId = requireRecord(args, 'params').jobId;
      return envelopeFromResult(await surface.getJob(client, requireString(jobId, 'jobId'), jobContext));
    }
    case 'cancel_job': {
      const jobId = requireRecord(args, 'params').jobId;
      return envelopeFromResult(await surface.cancelJob(client, requireString(jobId, 'jobId'), jobContext));
    }
    case 'retry_failed': {
      const jobId = requireRecord(args, 'params').jobId;
      return envelopeFromResult(await surface.retryFailed(client, requireString(jobId, 'jobId'), jobContext));
    }
    case 'query_activity': {
      const query = parseActivityQuery(args);
      return envelopeFromResult(await surface.queryActivity(client, query, jobContext));
    }
    case 'get_changes': {
      const query = parseActivityQuery(args);
      return envelopeFromResult(await surface.getChanges(client, query, jobContext));
    }
    default:
      throw notReady(`工具 ${name} 尚未接线`, { tool: name });
  }
}
