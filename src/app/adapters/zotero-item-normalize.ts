import type { NewZoteroItem, ZoteroCreator } from '../../modules/storage/index.js';

/**
 * 按 Zotero 原生条目结构规范化“新建条目”输入。
 *
 * Zotero 的硬约束（违反就抛错，例如
 * `Creator data cannot contain both 'name' and 'firstName'/'lastName' properties`）：
 *
 * - 每个 creator 只能是 `{creatorType, name}` **或** `{creatorType, firstName, lastName}`，
 *   不允许同时出现，也不允许出现值为 `null` 的多余键；
 * - 空字符串/null 的 creator 必须丢弃；
 * - 字段必须属于该 itemType（`Zotero.ItemFields.isValidForType`）；
 * - 字段值必须是字符串，去掉首尾空白与换行。
 */
export interface NormalizedItem {
  libraryId: number;
  itemType: string;
  fields: Record<string, string>;
  creators: Array<{ creatorType: string; name?: string; firstName?: string; lastName?: string }>;
  tags: string[];
  collections: string[];
}

interface ItemFieldsApi {
  /** 注意：Zotero 的签名是 isValidForType(fieldID, itemTypeID)，两个都是数字 ID。 */
  isValidForType?(fieldID: number, itemTypeID: number): boolean;
  getFieldID?(field: string): number | false;
  getFieldIDFromTypeAndBase?(itemType: string, field: string): number | false;
}

interface ItemTypesApi {
  getID?(itemType: string): number | false;
}

export function normalizeCreator(
  creator: Partial<ZoteroCreator> & { creatorType?: string | null },
): { creatorType: string; name?: string; firstName?: string; lastName?: string } | null {
  const creatorType = String(creator.creatorType ?? '').trim() || 'author';
  const name = String(creator.name ?? '').trim();
  if (name) return { creatorType, name };
  const firstName = String(creator.firstName ?? '').trim();
  const lastName = String(creator.lastName ?? '').trim();
  if (!firstName && !lastName) return null;
  if (!firstName) return { creatorType, lastName };
  return { creatorType, firstName, lastName };
}

export function normalizeCreators(
  creators: ReadonlyArray<Partial<ZoteroCreator> & { creatorType?: string | null }> | undefined,
): Array<{ creatorType: string; name?: string; firstName?: string; lastName?: string }> {
  const out: Array<{ creatorType: string; name?: string; firstName?: string; lastName?: string }> = [];
  for (const creator of creators ?? []) {
    const normalized = normalizeCreator(creator);
    if (normalized) out.push(normalized);
  }
  return out;
}

export function normalizeNewItem(
  zotero: { ItemFields?: ItemFieldsApi; ItemTypes?: ItemTypesApi } | null | undefined,
  input: NewZoteroItem,
): NormalizedItem {
  const itemType = String(input.itemType ?? '').trim() || 'journalArticle';
  const itemFields = zotero?.ItemFields;
  const itemTypeID = zotero?.ItemTypes?.getID?.(itemType);
  const fields: Record<string, string> = {};
  for (const [field, raw] of Object.entries(input.fields ?? {})) {
    if (raw === null || raw === undefined) continue;
    const value = String(raw).replace(/\s+/g, ' ').trim();
    if (!value) continue;
    // 仅在能解析成数字 ID 时才做类型校验；无法解析时保留字段，避免整条只剩作者。
    try {
      if (itemFields?.isValidForType && typeof itemTypeID === 'number' && itemTypeID > 0) {
        const fieldID = itemFields.getFieldID?.(field);
        if (typeof fieldID === 'number' && fieldID > 0
          && itemFields.isValidForType(fieldID, itemTypeID) === false) continue;
      }
    } catch {
      // 校验异常时保留字段。
    }
    fields[field] = value;
  }
  return {
    libraryId: input.libraryId,
    itemType,
    fields,
    creators: normalizeCreators(input.creators),
    tags: (input.tags ?? []).map((tag) => String(tag).trim()).filter(Boolean),
    collections: (input.collections ?? []).map((key) => String(key).trim()).filter(Boolean),
  };
}
