/**
 * 字段归属白名单。
 *
 * - 摘要只能写 `abstractNote`；AI 简记、指标、引文图只写插件存储；
 * - `extra` 只允许经 `ExtraFieldStore` 按行写入（v1.1.2），不得整段覆盖；
 * - 指标 / 引文 / 简记载荷里出现 `libraryCatalog`、`callNumber`、`abstractNote`
 *   视为越界写入，直接抛错（不是可降级的业务失败）；
 * - 标签只写 `tags`。
 */

import { FIELD_OWNERSHIP } from '../../contracts/storage.js';
import { TaskCancelledError, sleepWithSignal } from '../../core/cancellation.js';

export class FieldOwnershipError extends Error {
  readonly field: string;

  constructor(message: string, field: string) {
    super(message);
    this.name = 'FieldOwnershipError';
    this.field = field;
  }
}

/** Zotero 条目上唯一允许本插件写的字段。 */
export const ZOTERO_WRITABLE_FIELDS: readonly string[] = [
  FIELD_OWNERSHIP.abstract,
  FIELD_OWNERSHIP.tags,
  'extra',
];

/** 指标与引文图绝不能占用的条目字段。 */
export const FORBIDDEN_ITEM_FIELDS: readonly string[] = ['libraryCatalog', 'callNumber'];

const MAX_DEPTH = 6;

function collectKeys(value: unknown, keys: Set<string>, depth: number): void {
  if (depth > MAX_DEPTH || value === null || value === undefined) return;
  if (Array.isArray(value)) {
    for (const item of value) collectKeys(item, keys, depth + 1);
    return;
  }
  if (typeof value !== 'object') return;
  const record = value as Record<string, unknown>;
  for (const [key, item] of Object.entries(record)) {
    keys.add(key.toLowerCase());
    collectKeys(item, keys, depth + 1);
  }
}

export function findForbiddenFields(payload: unknown, forbidden: readonly string[] = FORBIDDEN_ITEM_FIELDS): string[] {
  const keys = new Set<string>();
  collectKeys(payload, keys, 0);
  return forbidden.filter((field) => keys.has(field.toLowerCase()));
}

export function assertNoForbiddenFields(payload: unknown, label: string, extra: readonly string[] = []): void {
  const forbidden = [...FORBIDDEN_ITEM_FIELDS, ...extra];
  const found = findForbiddenFields(payload, forbidden);
  if (found.length) {
    throw new FieldOwnershipError(`${label} 不得写入字段 ${found.join(', ')}：越界写入已拒绝`, found[0] ?? '');
  }
}

/** 大引文图仍在 Zotero 线程校验时分段让出事件循环，保留同样的深度与字段保护。 */
export async function assertNoForbiddenFieldsCooperatively(payload: unknown, label: string, extra: readonly string[] = [], signal?: AbortSignal): Promise<void> {
  const forbidden = [...FORBIDDEN_ITEM_FIELDS, ...extra];
  const keys = new Set<string>();
  const visit = async (value: unknown, depth: number): Promise<void> => {
    if (signal?.aborted) throw new TaskCancelledError('引文校验已停止');
    if (depth > MAX_DEPTH || !value || typeof value !== 'object') return;
    if (Array.isArray(value)) {
      for (const [index, item] of value.entries()) {
        await visit(item, depth + 1);
        if (index % 128 === 127) await sleepWithSignal(1, signal);
      }
    } else {
      for (const [key, item] of Object.entries(value)) { keys.add(key.toLowerCase()); await visit(item, depth + 1); }
    }
  };
  await visit(payload, 0);
  const found = forbidden.filter(field => keys.has(field.toLowerCase()));
  if (found.length) throw new FieldOwnershipError(`${label} 不得写入字段 ${found.join(', ')}：越界写入已拒绝`, found[0] ?? '');
}

export function assertWritableZoteroField(field: string): void {
  if (!ZOTERO_WRITABLE_FIELDS.includes(field)) {
    throw new FieldOwnershipError(
      `字段 ${field} 不属于本插件可写范围（只允许 ${ZOTERO_WRITABLE_FIELDS.join(' / ')}）`,
      field,
    );
  }
}
