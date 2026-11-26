/**
 * Zotero 读写边界。
 *
 * 真实 Zotero 绑定留给 12（app 集成）。本模块只声明接口并提供内存实现，
 * 测试与离线开发不得接触真实文库。
 */

import type {JobContext} from '../../contracts/jobs.js';
import type { CollectionRef, ItemRef } from '../../contracts/identity.js';
import { itemRefKey } from '../../contracts/identity.js';
import type { IdentifierQuery } from './doi.js';
import { harvestIdentifiers } from './doi.js';

export interface ZoteroCreator {
  firstName: string | null;
  lastName: string | null;
  name: string | null;
  creatorType: string;
}

export interface ZoteroItemRecord {
  ref: ItemRef;
  itemType: string;
  fields: Readonly<Record<string, string | null>>;
  creators: readonly ZoteroCreator[];
  tags: readonly string[];
  /** 条目所属收藏夹 key（同一文库内）。 */
  collections: readonly string[];
}

export interface ZoteroCollection {
  libraryId: number;
  collectionKey: string;
  name: string;
}

/** 只读访问；身份解析与写前重查都走这里。 */
export interface ZoteroLibraryReader {
  libraryIds(): Promise<number[]>;
  isReadOnly(libraryId: number): Promise<boolean>;
  getItem(ref: ItemRef): Promise<ZoteroItemRecord | null>;
  listItemsWithTag(libraryId: number, tag: string): Promise<ZoteroItemRecord[]>;
  findByIdentifiers(libraryId: number, query: IdentifierQuery): Promise<ZoteroItemRecord[]>;
  listCollections(libraryId: number): Promise<ZoteroCollection[]>;
}

export interface NewZoteroItem {
  libraryId: number;
  itemType: string;
  fields: Readonly<Record<string, string | null>>;
  creators?: readonly ZoteroCreator[];
  tags?: readonly string[];
  collections?: readonly string[];
}

/** 唯一的 Zotero 写入接口；只有 storage 服务可以调用。 */
export interface ZoteroWriter {
  splitPdfAttachment?(parent:ItemRef,attachment:ItemRef,title:string,doi:string|null,ctx?:JobContext):Promise<ItemRef>;
  /** value 为 null 时清除字段。 */
  setField(ref: ItemRef, field: string, value: string | null): Promise<void>;
  /** 覆盖作者列表（回填元数据用）。可选：旧的假实现没有这个方法。 */
  setCreators?(ref: ItemRef, creators: readonly ZoteroCreator[]): Promise<void>;
  addTags(ref: ItemRef, tags: readonly string[]): Promise<void>;
  replaceTags(ref: ItemRef, tags: readonly string[]): Promise<void>;
  removeTag(ref: ItemRef, tag: string): Promise<void>;
  createItem(item: NewZoteroItem): Promise<ItemRef>;
  /**
   * 交给 Zotero 原生“按标识符添加”（Add Item by Identifier）创建条目。
   * 返回新建的条目；Zotero 不支持或翻译器失败时返回空数组，由调用方回退。
   */
  createItemsByIdentifier?(
    identifier: Record<string, string>,
    libraryId: number,
    collectionKeys?: readonly string[],
  ): Promise<ItemRef[]>;

  addToCollection(ref: ItemRef, target: CollectionRef): Promise<void>;
  removeFromCollection(ref: ItemRef, target: CollectionRef): Promise<void>;
  deleteItem(ref: ItemRef): Promise<void>;
}

export interface ZoteroGateway extends ZoteroLibraryReader, ZoteroWriter {}

export function matchesIdentifierQuery(record: ZoteroItemRecord, query: IdentifierQuery): boolean {
  const harvest = harvestIdentifiers({ fields: record.fields });
  if (query.doi && harvest.doi === query.doi) return true;
  if (query.pmid && harvest.pmid === query.pmid) return true;
  if (query.arxivId && harvest.arxivId === query.arxivId) return true;
  if (query.openAlexId && harvest.openAlexId === query.openAlexId) return true;
  if (query.semanticScholarId && harvest.semanticScholarId === query.semanticScholarId) return true;
  return false;
}

export interface FakeItemInit {
  libraryId?: number;
  itemKey?: string;
  itemType?: string;
  fields?: Record<string, string | null>;
  creators?: ZoteroCreator[];
  tags?: string[];
  collections?: string[];
}

export interface FakeZoteroOptions {
  items?: FakeItemInit[];
  readOnlyLibraryIds?: number[];
  libraryIds?: number[];
  collections?: ZoteroCollection[];
}

export type FakeWriteOperation =
  | 'setField'
  | 'addTags'
  | 'replaceTags'
  | 'removeTag'
  | 'createItem'
  | 'addToCollection'
  | 'removeFromCollection'
  | 'deleteItem';

export interface FakeWrite {
  operation: FakeWriteOperation;
  ref: ItemRef | null;
  field: string | null;
  value: string | null;
}

export interface FakeZotero extends ZoteroGateway {
  readonly writes: FakeWrite[];
  /** 模拟用户在 Zotero 里改字段（绕过插件写入路径）。 */
  setFieldValue(ref: ItemRef, field: string, value: string | null): void;
  setTags(ref: ItemRef, tags: string[]): void;
  /** 模拟文库权限变化（例如切到只读的群组文库）。 */
  setReadOnly(libraryId: number, readOnly: boolean): void;
  readRecord(ref: ItemRef): ZoteroItemRecord | null;
  allRecords(): ZoteroItemRecord[];
}

interface MutableItem {
  ref: ItemRef;
  itemType: string;
  fields: Record<string, string | null>;
  creators: ZoteroCreator[];
  tags: string[];
  collections: string[];
}

function cloneRecord(item: MutableItem): ZoteroItemRecord {
  return {
    ref: { ...item.ref },
    itemType: item.itemType,
    fields: { ...item.fields },
    creators: item.creators.map((creator) => ({ ...creator })),
    tags: [...item.tags],
    collections: [...item.collections],
  };
}

function findMutable(items: Map<string, MutableItem>, ref: ItemRef): MutableItem {
  const key = itemRefKey(ref);
  const item = key ? items.get(key) : undefined;
  if (!item) throw new Error(`条目不存在: ${ref.libraryId}/${ref.itemKey}`);
  return item;
}

/**
 * 内存版 Zotero。
 *
 * - 只读文库在写入时直接抛错，服务层会先检查并返回 denied；
 * - 每次写入都记录在 `writes`，便于断言“写了什么、写了多少次”；
 * - `setFieldValue` / `setTags` 用来模拟用户并发编辑。
 */
export function createFakeZotero(options: FakeZoteroOptions = {}): FakeZotero {
  const items = new Map<string, MutableItem>();
  const readOnly = new Set<number>(options.readOnlyLibraryIds ?? []);
  const libraries = new Set<number>(options.libraryIds ?? []);
  const collections = new Map<string, ZoteroCollection>();
  const writes: FakeWrite[] = [];
  let sequence = 0;

  for (const collection of options.collections ?? []) {
    collections.set(`${collection.libraryId}/${collection.collectionKey}`, { ...collection });
    libraries.add(collection.libraryId);
  }

  for (const init of options.items ?? []) {
    sequence += 1;
    const libraryId = init.libraryId ?? 1;
    const itemKey = init.itemKey ?? `FAKE${String(sequence).padStart(4, '0')}`;
    const item: MutableItem = {
      ref: { libraryId, itemKey },
      itemType: init.itemType ?? 'journalArticle',
      fields: { ...(init.fields ?? {}) },
      creators: (init.creators ?? []).map((creator) => ({ ...creator })),
      tags: [...(init.tags ?? [])],
      collections: [...(init.collections ?? [])],
    };
    items.set(`${libraryId}/${itemKey}`, item);
    libraries.add(libraryId);
  }

  const record = (operation: FakeWriteOperation, ref: ItemRef | null, field: string | null, value: string | null): void => {
    writes.push({ operation, ref: ref ? { ...ref } : null, field, value });
  };

  const assertWritable = (libraryId: number): void => {
    if (readOnly.has(libraryId)) throw new Error(`文库只读，拒绝写入: ${libraryId}`);
  };

  const gateway: FakeZotero = {
    writes,
    async libraryIds() {
      return [...libraries].sort((left, right) => left - right);
    },
    async isReadOnly(libraryId: number) {
      return readOnly.has(libraryId);
    },
    async getItem(ref: ItemRef) {
      const item = items.get(itemRefKey(ref) ?? '');
      return item ? cloneRecord(item) : null;
    },
    async listItemsWithTag(libraryId: number, tag: string) {
      return [...items.values()]
        .filter((item) => item.ref.libraryId === libraryId && item.tags.includes(tag))
        .map(cloneRecord);
    },
    async findByIdentifiers(libraryId: number, query: IdentifierQuery) {
      return [...items.values()]
        .filter((item) => item.ref.libraryId === libraryId && matchesIdentifierQuery(cloneRecord(item), query))
        .map(cloneRecord);
    },
    async listCollections(libraryId: number) {
      return [...collections.values()].filter((collection) => collection.libraryId === libraryId).map((collection) => ({ ...collection }));
    },
    async setField(ref: ItemRef, field: string, value: string | null) {
      assertWritable(ref.libraryId);
      const item = findMutable(items, ref);
      item.fields[field] = value;
      record('setField', ref, field, value);
    },
    async addTags(ref: ItemRef, tags: readonly string[]) {
      assertWritable(ref.libraryId);
      const item = findMutable(items, ref);
      for (const tag of tags) if (!item.tags.includes(tag)) item.tags.push(tag);
      record('addTags', ref, 'tags', tags.join(','));
    },
    async replaceTags(ref: ItemRef, tags: readonly string[]) {
      assertWritable(ref.libraryId);
      const item = findMutable(items, ref);
      item.tags = [...tags];
      record('replaceTags', ref, 'tags', tags.join(','));
    },
    async removeTag(ref: ItemRef, tag: string) {
      assertWritable(ref.libraryId);
      const item = findMutable(items, ref);
      item.tags = item.tags.filter((current) => current !== tag);
      record('removeTag', ref, 'tags', tag);
    },
    async createItem(input: NewZoteroItem) {
      assertWritable(input.libraryId);
      sequence += 1;
      const itemKey = `NEW${String(sequence).padStart(4, '0')}`;
      const item: MutableItem = {
        ref: { libraryId: input.libraryId, itemKey },
        itemType: input.itemType,
        fields: { ...input.fields },
        creators: (input.creators ?? []).map((creator) => ({ ...creator })),
        tags: [...(input.tags ?? [])],
        collections: [...(input.collections ?? [])],
      };
      items.set(`${input.libraryId}/${itemKey}`, item);
      libraries.add(input.libraryId);
      record('createItem', item.ref, null, input.fields.title ?? null);
      return { ...item.ref };
    },
    async addToCollection(ref: ItemRef, target: CollectionRef) {
      assertWritable(ref.libraryId);
      if (target.libraryId !== ref.libraryId) throw new Error('收藏夹与条目不在同一文库');
      const known = [...collections.values()].some(
        (collection) => collection.libraryId === target.libraryId && collection.collectionKey === target.collectionKey,
      );
      if (collections.size > 0 && !known) throw new Error(`收藏夹不存在: ${target.collectionKey}`);
      const item = findMutable(items, ref);
      if (!item.collections.includes(target.collectionKey)) item.collections.push(target.collectionKey);
      record('addToCollection', ref, target.collectionKey, null);
    },
    async removeFromCollection(ref: ItemRef, target: CollectionRef) {
      assertWritable(ref.libraryId);
      const item = findMutable(items, ref);
      item.collections = item.collections.filter((key) => key !== target.collectionKey);
      record('removeFromCollection', ref, target.collectionKey, null);
    },
    async deleteItem(ref: ItemRef) {
      assertWritable(ref.libraryId);
      items.delete(itemRefKey(ref) ?? '');
      record('deleteItem', ref, null, null);
    },
    setFieldValue(ref: ItemRef, field: string, value: string | null) {
      const item = findMutable(items, ref);
      item.fields[field] = value;
    },
    setTags(ref: ItemRef, tags: string[]) {
      const item = findMutable(items, ref);
      item.tags = [...tags];
    },
    setReadOnly(libraryId: number, isReadOnly: boolean) {
      if (isReadOnly) readOnly.add(libraryId);
      else readOnly.delete(libraryId);
    },
    readRecord(ref: ItemRef) {
      const item = items.get(itemRefKey(ref) ?? '');
      return item ? cloneRecord(item) : null;
    },
    allRecords() {
      return [...items.values()].map(cloneRecord);
    },
  };

  return gateway;
}
