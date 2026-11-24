import type { AgentActivityQuery, AgentEnrichmentField, AgentEnrichmentRequest } from '../contracts/agent.js';
import { AUDIT_EVENT_KINDS, normalizePageSize } from '../contracts/agent.js';
import { isIsoDateTime } from '../contracts/provenance.js';
import type { CollectionRef, ItemRef } from '../contracts/identity.js';
import { invalidRequest } from './errors.js';

/**
 * 输入校验。
 *
 * 外部 Agent 传入的一切都视为不可信数据：形状、类型、范围、条数上限都要显式校验，
 * 校验失败统一抛 `invalid_request`（不猜测意图、不做隐式修正）。
 */

const REQUEST_ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;
const ITEM_KEY_PATTERN = /^[A-Za-z0-9]{1,32}$/;
const MISSING_FIELDS = ['abstract', 'doi', 'title', 'year', 'fulltext'] as const;
const ENRICHMENT_FIELDS: readonly AgentEnrichmentField[] = ['abstract', 'fulltext', 'metrics'];

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function requireRecord(value: unknown, label: string): Record<string, unknown> {
  if (!isRecord(value)) throw invalidRequest(`${label} 必须是对象`);
  return value;
}

export function optionalString(value: unknown, label: string, maxLength = 500): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string') throw invalidRequest(`${label} 必须是字符串`);
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (trimmed.length > maxLength) throw invalidRequest(`${label} 超过 ${maxLength} 字符上限`);
  return trimmed;
}

export function optionalBoolean(value: unknown, label: string, fallback: boolean): boolean {
  if (value === null || value === undefined) return fallback;
  if (typeof value !== 'boolean') throw invalidRequest(`${label} 必须是布尔值`);
  return value;
}

export function requireRequestId(value: unknown): string {
  const text = optionalString(value, 'requestId', 128);
  if (!text) throw invalidRequest('requestId 不能为空');
  if (!REQUEST_ID_PATTERN.test(text)) {
    throw invalidRequest('requestId 只允许字母、数字与 . _ : -（最长 128 字符）');
  }
  return text;
}

export function parseItemRef(value: unknown, label = 'item'): ItemRef {
  const record = requireRecord(value, label);
  const libraryId = record.libraryId;
  const itemKey = record.itemKey;
  if (typeof libraryId !== 'number' || !Number.isInteger(libraryId) || libraryId <= 0) {
    throw invalidRequest(`${label}.libraryId 必须是正整数`);
  }
  if (typeof itemKey !== 'string' || !ITEM_KEY_PATTERN.test(itemKey)) {
    throw invalidRequest(`${label}.itemKey 必须是 1-32 位字母数字（Zotero item key，不是数值 itemID）`);
  }
  return { libraryId, itemKey };
}

export function parseItemRefs(value: unknown, options: { max: number; min?: number }): ItemRef[] {
  if (!Array.isArray(value)) throw invalidRequest('items 必须是数组');
  const min = options.min ?? 1;
  if (value.length < min) throw invalidRequest(`items 至少 ${min} 项`);
  if (value.length > options.max) throw invalidRequest(`items 最多 ${options.max} 项`);
  const seen = new Set<string>();
  const refs: ItemRef[] = [];
  for (const [index, entry] of value.entries()) {
    const ref = parseItemRef(entry, `items[${index}]`);
    const key = `${ref.libraryId}/${ref.itemKey}`;
    if (seen.has(key)) continue;
    seen.add(key);
    refs.push(ref);
  }
  return refs;
}

export function parseCollectionRef(value: unknown): CollectionRef | null {
  if (value === null || value === undefined) return null;
  const record = requireRecord(value, 'collection');
  const libraryId = record.libraryId;
  const collectionKey = record.collectionKey;
  if (typeof libraryId !== 'number' || !Number.isInteger(libraryId) || libraryId <= 0) {
    throw invalidRequest('collection.libraryId 必须是正整数');
  }
  if (typeof collectionKey !== 'string' || !ITEM_KEY_PATTERN.test(collectionKey)) {
    throw invalidRequest('collection.collectionKey 必须是 1-32 位字母数字');
  }
  return { libraryId, collectionKey };
}

export function parseEnrichmentFields(value: unknown): AgentEnrichmentField[] {
  if (!Array.isArray(value)) throw invalidRequest('fields 必须是数组');
  if (value.length === 0) throw invalidRequest('fields 不能为空');
  const seen = new Set<AgentEnrichmentField>();
  for (const entry of value) {
    if (typeof entry !== 'string' || !ENRICHMENT_FIELDS.includes(entry as AgentEnrichmentField)) {
      throw invalidRequest(`fields 只支持 ${ENRICHMENT_FIELDS.join(' / ')}`);
    }
    seen.add(entry as AgentEnrichmentField);
  }
  return [...seen];
}

export function parseMissingField(value: unknown): string | null {
  const text = optionalString(value, 'missingField', 32);
  if (!text) return null;
  if (!(MISSING_FIELDS as readonly string[]).includes(text)) {
    throw invalidRequest(`missingField 只支持 ${MISSING_FIELDS.join(' / ')}`);
  }
  return text;
}

export function parseEnrichmentRequest(value: unknown): AgentEnrichmentRequest {
  const record = requireRecord(value, 'params');
  const requestId = requireRequestId(record.requestId);
  const strategy = record.strategy ?? 'fill_missing';
  if (strategy !== 'fill_missing') {
    throw invalidRequest('首版唯一策略是 fill_missing；不支持覆盖已有字段');
  }
  const fields = parseEnrichmentFields(record.fields);
  const snapshotId = optionalString(record.snapshotId, 'snapshotId', 128);
  const items = record.items === null || record.items === undefined ? null : parseItemRefs(record.items, { max: 500 });
  if (!snapshotId && !items) throw invalidRequest('snapshotId 与 items 必须提供其一');
  if (snapshotId && items) throw invalidRequest('snapshotId 与 items 不能同时提供');
  return {
    requestId,
    snapshotId,
    items,
    fields,
    strategy: 'fill_missing',
    dryRun: optionalBoolean(record.dryRun, 'dryRun', false),
  };
}

function parseOptionalTimestamp(value: unknown, label: string): string | null {
  const text = optionalString(value, label, 40);
  if (!text) return null;
  if (!isIsoDateTime(text)) throw invalidRequest(`${label} 必须是带时间的 ISO 8601（不接受仅有年份）`);
  return text;
}

export function parseActivityQuery(value: unknown): AgentActivityQuery {
  const record = isRecord(value) ? value : {};
  const kindsValue = record.kinds;
  let kinds: AgentActivityQuery['kinds'];
  if (kindsValue === null || kindsValue === undefined) {
    kinds = [...AUDIT_EVENT_KINDS];
  } else {
    if (!Array.isArray(kindsValue) || kindsValue.length === 0) {
      throw invalidRequest('kinds 必须是非空数组');
    }
    const parsed: AgentActivityQuery['kinds'] = [];
    for (const entry of kindsValue) {
      if (typeof entry !== 'string' || !(AUDIT_EVENT_KINDS as readonly string[]).includes(entry)) {
        throw invalidRequest(`未知审计事件类型 ${String(entry)}`);
      }
      if (!parsed.includes(entry as AgentActivityQuery['kinds'][number])) {
        parsed.push(entry as AgentActivityQuery['kinds'][number]);
      }
    }
    kinds = parsed;
  }
  const limitValue = record.limit;
  if (limitValue !== null && limitValue !== undefined && typeof limitValue !== 'number') {
    throw invalidRequest('limit 必须是数字');
  }
  return {
    clientId: optionalString(record.clientId, 'clientId', 128),
    jobId: optionalString(record.jobId, 'jobId', 128),
    operationId: optionalString(record.operationId, 'operationId', 128),
    item: record.item === null || record.item === undefined ? null : parseItemRef(record.item),
    since: parseOptionalTimestamp(record.since, 'since'),
    until: parseOptionalTimestamp(record.until, 'until'),
    kinds,
    cursor: optionalString(record.cursor, 'cursor', 200),
    limit: normalizePageSize(typeof limitValue === 'number' ? limitValue : null),
  };
}

/** 游标：`v1.<filterHash>.<offset>`；filterHash 防止把游标用于另一组筛选条件。 */
export interface AgentCursor {
  offset: number;
  filterHash: string;
}

function djb2(text: string): string {
  let hash = 5381;
  for (let index = 0; index < text.length; index += 1) {
    hash = ((hash << 5) + hash + text.charCodeAt(index)) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

export function cursorFilterHash(parts: unknown): string {
  return djb2(JSON.stringify(parts));
}

export function encodeCursor(offset: number, filterHash: string): string {
  return `v1.${filterHash}.${Math.max(0, Math.trunc(offset))}`;
}

export function decodeCursor(cursor: string | null, filterHash: string): AgentCursor {
  if (!cursor) return { offset: 0, filterHash };
  const parts = cursor.split('.');
  if (parts.length !== 3 || parts[0] !== 'v1') throw invalidRequest('cursor 格式无效');
  const [, hash, offsetText] = parts;
  if (hash !== filterHash) throw invalidRequest('cursor 与当前查询条件不匹配，请从第一页重新查询');
  const offset = Number(offsetText);
  if (!Number.isInteger(offset) || offset < 0) throw invalidRequest('cursor 已损坏');
  return { offset, filterHash };
}
