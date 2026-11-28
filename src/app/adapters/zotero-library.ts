import {readPdfBibliography} from './pdf-bibliography.js';
import {throwIfAborted} from '../../core/cancellation.js';
import type { CollectionRef, ItemRef } from '../../contracts/identity.js';
import { itemRefKey } from '../../contracts/identity.js';
import type { JobContext } from '../../contracts/jobs.js';
import { createProvenance } from '../../contracts/provenance.js';
import { notFound, succeeded, type ProviderResult } from '../../contracts/results.js';
import type { IdentifierQuery } from '../../modules/storage/index.js';
import { matchesIdentifierQuery } from '../../modules/storage/index.js';
import type {
  NewZoteroItem,
  ZoteroCollection,
  ZoteroCreator,
  ZoteroGateway,
  ZoteroItemRecord,
} from '../../modules/storage/index.js';
import type { RuntimeCollection, RuntimeItem, RuntimeZotero } from '../runtime.js';
import { normalizeNewItem, normalizeCreators as normalizeCreatorsForZotero } from './zotero-item-normalize.js';

/**
 * 读取的字段集合。
 *
 * 只取身份、期刊与摘要判断真正用到的字段（见 `storage/identity.ts` 与
 * `storage/doi.ts` 的 `harvestIdentifiers`），避免整条目读取。
 */
export const READ_FIELDS = [
  'title',
  'DOI',
  'extra',
  'url',
  'date',
  'publicationTitle',
  'journalAbbreviation',
  'ISSN',
  'abstractNote',
  'shortTitle',
  'language',
] as const;

/** 摘要写入字段由 storage 守卫控制，这里不做额外限制。 */

function emptyToNull(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const text = String(value);
  return text.trim() ? text : null;
}

function mapCreator(creator: {
  firstName?: string | null;
  lastName?: string | null;
  name?: string | null;
  creatorType?: string | null;
  fieldMode?: number | null;
}): ZoteroCreator {
  const singleField = creator.fieldMode === 1 || Boolean(creator.name);
  return {
    firstName: emptyToNull(creator.firstName),
    lastName: emptyToNull(creator.lastName),
    name: singleField ? emptyToNull(creator.name ?? creator.lastName) : null,
    creatorType: creator.creatorType ?? 'author',
  };
}

/**
 * 真实 Zotero 读写绑定。
 *
 * 已核对 API（Zotero 10.0.6 omni.ja）：
 * - `Zotero.Items.getByLibraryAndKeyAsync(libraryID, key)`
 * - `Zotero.Items.getAll(libraryID, onlyTopLevel, includeDeleted, asIDs)`
 * - `Zotero.Collections.getByLibraryAndKeyAsync(libraryID, key)` / `getByLibrary(libraryID, recursive)`
 * - `Zotero.Item#getCreators()/addToCollection()/removeFromCollection()/saveTx()`
 *
 * 未提供 `getCreators()` 时作者列表为空，身份解析会降级为“仅按标识符匹配”，
 * 不会抛错（不同 Zotero 版本差异由能力探测吸收）。
 */
export function createZoteroLibraryGateway(zotero: RuntimeZotero): ZoteroGateway {
  const itemsApi = zotero.Items;
  const collectionsApi = zotero.Collections;
  if (!itemsApi || !collectionsApi) throw new Error('Zotero.Items / Zotero.Collections 不可用');

  const itemByRef = async (ref: ItemRef): Promise<RuntimeItem | null> => {
    const ready = await itemsApi.getByLibraryAndKeyAsync(ref.libraryId, ref.itemKey);
    return ready || null;
  };

  const itemById = async (id: number): Promise<RuntimeItem | null> => {
    const ready = await itemsApi.getAsync(id);
    const list = Array.isArray(ready) ? ready : [ready];
    return list[0] ?? null;
  };

  const collectionKey = (collectionID: number): string | null => {
    const collection = collectionsApi.get(collectionID);
    return collection ? collection.key : null;
  };

  const toRecord = async (item: RuntimeItem): Promise<ZoteroItemRecord> => {
    const fields: Record<string, string | null> = {};
    for (const field of READ_FIELDS) {
      try {
        fields[field] = emptyToNull(item.getField(field));
      } catch {
        fields[field] = null;
      }
    }
    const creators = item.getCreators ? item.getCreators().map(mapCreator) : [];
    const tags = item.getTags().map((tag) => tag.tag);
    const collections = item
      .getCollections()
      .map(collectionKey)
      .filter((key): key is string => Boolean(key));
    return {
      ref: { libraryId: item.libraryID, itemKey: item.key },
      itemType: item.itemType,
      fields,
      creators,
      tags,
      collections,
    };
  };

  const allRecords = async (libraryId: number): Promise<ZoteroItemRecord[]> => {
    if (!itemsApi.getAll) return [];
    const ids = await itemsApi.getAll(libraryId, true, false, true);
    const records: ZoteroItemRecord[] = [];
    for (const id of ids) {
      const item = await itemById(id);
      if (!item || item.deleted) continue;
      if (!item.isRegularItem()) continue;
      records.push(await toRecord(item));
    }
    return records;
  };

  const save = async (item: RuntimeItem, options?: Record<string, unknown>): Promise<void> => {
    await item.saveTx(options);
  };

  return {
    async libraryIds() {
      const libraries = zotero.Libraries?.getAll() ?? [];
      return libraries
        .filter((library) => {
          const type = (library as { libraryType?: string }).libraryType;
          return type !== 'feed';
        })
        .map((library) => library.libraryID)
        .sort((left, right) => left - right);
    },

    async isReadOnly(libraryId) {
      const library = zotero.Libraries?.get(libraryId);
      if (!library) return true;
      return library.editable === false;
    },

    async getItem(ref) {
      const item = await itemByRef(ref);
      if (!item || item.deleted) return null;
      return toRecord(item);
    },

    async listItemsWithTag(libraryId, tag) {
      const records = await allRecords(libraryId);
      return records.filter((record) => record.tags.includes(tag));
    },

    async findByIdentifiers(libraryId, query: IdentifierQuery) {
      const records = await allRecords(libraryId);
      return records.filter((record) => matchesIdentifierQuery(record, query));
    },

    async listCollections(libraryId) {
      // recursive=true：子收藏夹（如“1.3.2 某小节”）也必须可见，
      // 否则"把文献加入子收藏夹"会被 storage 误判成"目标收藏夹不存在"。
      const collections = collectionsApi.getByLibrary?.(libraryId, true, false) ?? [];
      return collections.map(
        (collection): ZoteroCollection => ({
          libraryId,
          collectionKey: collection.key,
          name: collection.name,
        }),
      );
    },

    async setField(ref, field, value) {
      const item = await itemByRef(ref);
      if (!item) throw new Error(`条目不存在：${itemRefKey(ref) ?? ''}`);
      item.setField(field, value ?? '');
      await save(item);
    },

    /** 写入作者列表（回填元数据用；调用方负责只在原本无作者时调用）。 */
    async setCreators(ref, creators) {
      const item = await itemByRef(ref);
      if (!item) throw new Error(`条目不存在：${itemRefKey(ref) ?? ''}`);
      if (!item.setCreators) throw new Error('当前 Zotero 不支持写入作者');
      // Zotero 不允许同一条目同时给 name 与 firstName/lastName：按有无 name 二选一。
      item.setCreators(normalizeCreatorsForZotero(creators));
      await save(item);
    },

    async addTags(ref, tags) {
      const item = await itemByRef(ref);
      if (!item) throw new Error(`条目不存在：${itemRefKey(ref) ?? ''}`);
      let changed = false;
      for (const tag of tags) {
        const existing = item.getTags().some((entry) => entry.tag === tag);
        if (!existing && item.addTag(tag)) changed = true;
      }
      if (changed) await save(item);
    },

    async replaceTags(ref, tags) {
      const item = await itemByRef(ref);
      if (!item) throw new Error(`条目不存在：${itemRefKey(ref) ?? ''}`);
      for (const entry of item.getTags()) item.removeTag(entry.tag);
      for (const tag of tags) item.addTag(tag);
      await save(item);
    },

    async removeTag(ref, tag) {
      const item = await itemByRef(ref);
      if (!item) throw new Error(`条目不存在：${itemRefKey(ref) ?? ''}`);
      item.removeTag(tag);
      await save(item);
    },

    async splitPdfAttachment(parentRef,attachmentRef,title,doi,ctx){
      const parent=await itemByRef(parentRef),pdf=await itemByRef(attachmentRef) as (RuntimeItem&{parentID:number|null;save():Promise<number>})|null;
      const db=(zotero as RuntimeZotero&{DB?:{executeTransaction<T>(fn:()=>Promise<T>):Promise<T>}}).DB;
      if(!parent||!pdf||!db||!zotero.Item||pdf.attachmentContentType!=='application/pdf'||pdf.parentID!==parent.id)throw Error('PDF 归属已改变或事务通道不可用，未拆分');
      const oldParent=pdf.parentID,expectedTitle=String(parent.getField('title'));
      const selected=zotero.getMainWindow?.()?.ZoteroPane?.getSelectedCollection?.(false);
      const targets=selected&&typeof selected==='object'&&selected.libraryID===parent.libraryID?[selected.id]:parent.getCollections();
      const metadata=await readPdfBibliography(zotero,title,doi,ctx);throwIfAborted(ctx?.signal);
      if(pdf.parentID!==oldParent||String(parent.getField('title'))!==expectedTitle)throw Error('解析期间原条目或 PDF 归属已变化，未拆分');
      try{return await db.executeTransaction(async()=>{
        throwIfAborted(ctx?.signal);
        const item=new zotero.Item!('journalArticle') as RuntimeItem&{save():Promise<number>};item.libraryID=parent.libraryID;
        for(const [field,value]of Object.entries(metadata.fields))item.setField(field,value);
        if(metadata.creators.length)item.setCreators?.(metadata.creators);
        for(const id of targets)item.addToCollection?.(id);
        await item.save();throwIfAborted(ctx?.signal);pdf.parentID=item.id;await pdf.save();return {libraryId:item.libraryID,itemKey:item.key};
      });}catch(error){pdf.parentID=oldParent;throw error;}
    },

    /**
     * 走 Zotero 原生“按标识符添加”管线建条目。
     *
     * 这样字段、作者、期刊、年份等全部由 Zotero 的官方翻译器完成，
     * 避免插件自己拼元数据时出现「只有作者、没有题名」这类结构性问题。
     */
    async createItemsByIdentifier(identifier, libraryId, collectionKeys = []) {
      const api = zotero as unknown as {
        Translate?: { Search?: new () => unknown };
        Collections?: { getByLibraryAndKeyAsync?(lib: number, key: string): Promise<{ id?: number } | null> };
      };
      const SearchCtor = api.Translate?.Search;
      if (typeof SearchCtor !== 'function') return [];
      try {
        const search = new SearchCtor() as {
          setIdentifier?(value: Record<string, string>): void;
          setLibraryID?(id: number): void;
          getTranslators?(): Promise<unknown[]>;
          setTranslator?(translators: unknown[]): void;
          translate?(options: Record<string, unknown>): Promise<Array<{ libraryID?: number; key?: string }>>;
        };
        search.setIdentifier?.(identifier);
        search.setLibraryID?.(libraryId);
        const translators = (await search.getTranslators?.()) ?? [];
        if (!translators.length) return [];
        search.setTranslator?.(translators);
        const collectionIDs: number[] = [];
        for (const key of collectionKeys) {
          try {
            const collection = await api.Collections?.getByLibraryAndKeyAsync?.(libraryId, key);
            if (collection?.id) collectionIDs.push(collection.id);
          } catch {
            // 收藏夹解析失败只影响归档，不影响建条目。
          }
        }
        const items = (await search.translate?.({
          libraryID: libraryId,
          collections: collectionIDs,
          saveOptions: { forceType: false },
        })) ?? [];
        return items
          .filter((item) => typeof item?.key === 'string' && item.key)
          .map((item) => ({ libraryId: item.libraryID ?? libraryId, itemKey: String(item.key) }));
      } catch {
        return [];
      }
    },

    async createItem(input: NewZoteroItem) {
      const ctor = zotero.Item;
      if (!ctor) throw new Error('Zotero.Item 构造器不可用');
      // 统一按 Zotero 原生条目结构规范化：字段需属于该类型、作者二选一、空值丢弃。
      const normalized = normalizeNewItem(zotero as unknown as Parameters<typeof normalizeNewItem>[0], input);
      const item = new ctor(normalized.itemType);
      item.libraryID = normalized.libraryId;
      for (const [field, value] of Object.entries(normalized.fields)) item.setField(field, value);
      if (normalized.creators.length && item.setCreators) item.setCreators(normalized.creators);
      for (const tag of normalized.tags) item.addTag(tag);
      for (const key of normalized.collections) {
        const collection = await collectionsApi.getByLibraryAndKeyAsync(normalized.libraryId, key);
        if (collection && item.addToCollection) item.addToCollection(collection.id);
      }
      await save(item);
      return { libraryId: item.libraryID, itemKey: item.key };
    },

    async addToCollection(ref, target: CollectionRef) {
      const item = await itemByRef(ref);
      if (!item) throw new Error(`条目不存在：${itemRefKey(ref) ?? ''}`);
      const collection = await collectionsApi.getByLibraryAndKeyAsync(
        target.libraryId,
        target.collectionKey,
      );
      if (!collection) throw new Error(`收藏夹不存在：${target.libraryId}/${target.collectionKey}`);
      if (item.addToCollection) item.addToCollection(collection.id);
      await save(item);
    },

    async removeFromCollection(ref, target: CollectionRef) {
      const item = await itemByRef(ref);
      if (!item) throw new Error(`条目不存在：${itemRefKey(ref) ?? ''}`);
      const collection = await collectionsApi.getByLibraryAndKeyAsync(
        target.libraryId,
        target.collectionKey,
      );
      if (!collection) return;
      if (item.removeFromCollection) item.removeFromCollection(collection.id);
      await save(item);
    },

    async deleteItem(ref) {
      const item = await itemByRef(ref);
      if (!item) return;
      item.deleted = true;
      await save(item);
    },
  };
}

export interface CollectionItemQuery {
  listCollectionItems(
    collection: CollectionRef,
    options: { includeSubcollections: boolean },
    ctx: JobContext,
  ): Promise<ProviderResult<ItemRef[]>>;
  memberships(item: ItemRef, ctx: JobContext): Promise<ProviderResult<CollectionRef[]>>;
}

function collectionProvenance(ctx: JobContext, note: string) {
  return createProvenance({
    provider: 'zotero',
    sourceUrl: null,
    fetchedAt: ctx.now(),
    schemaVersion: '1.0.0',
    method: 'zotero-collection',
    note,
  });
}

/** 收藏夹成员只读查询（`StorageService.collections` 的接线实现）。 */
export function createCollectionQuery(zotero: RuntimeZotero): CollectionItemQuery {
  const collectionsApi = zotero.Collections;
  const itemsApi = zotero.Items;
  if (!collectionsApi || !itemsApi) throw new Error('Zotero.Collections / Zotero.Items 不可用');

  const resolve = async (ref: CollectionRef): Promise<RuntimeCollection | null> => {
    const collection = await collectionsApi.getByLibraryAndKeyAsync(
      ref.libraryId,
      ref.collectionKey,
    );
    return collection || null;
  };

  return {
    async listCollectionItems(collection, options, ctx) {
      const found = await resolve(collection);
      if (!found) return notFound<ItemRef[]>([], `收藏夹不存在：${collection.libraryId}/${collection.collectionKey}`);
      const includeSubcollections = options.includeSubcollections;
      /** getChildItems/getChildCollections 在数据未加载时会抛 UnloadedDataException，先按需加载。 */
      const ensureLoaded = async (target: RuntimeCollection): Promise<void> => {
        if (typeof target.loadDataType !== 'function') return;
        for (const type of ['childItems', 'childCollections']) {
          try {
            await target.loadDataType(type);
          } catch {
            // 某些版本不支持该 dataType，忽略。
          }
        }
      };
      const itemIds: number[] = [];
      const visited = new Set<number>();
      const collect = async (target: RuntimeCollection): Promise<void> => {
        if (visited.has(target.id)) return;
        visited.add(target.id);
        await ensureLoaded(target);
        try {
          itemIds.push(...(await target.getChildItems(true, false)));
        } catch {
          // 单个收藏夹读取失败不影响其它节点。
        }
      };
      await collect(found);
      if (includeSubcollections) {
        // 优先用“全库收藏夹 + parentID”拼树：不依赖每个对象是否已加载 childCollections。
        let all: RuntimeCollection[] = [];
        try {
          all = (await collectionsApi.getByLibrary?.(collection.libraryId, true, false)) ?? [];
        } catch {
          all = [];
        }
        // 与 Zotero「显示子收藏夹中的条目」完全同源：优先调用它自己用的 getDescendents。
        let descendants: RuntimeCollection[] = [];
        try {
          const raw = found.getDescendents?.(false, 'collection') ?? [];
          for (const entry of raw) {
            /**
             * Zotero 10 的 `getDescendents(false, 'collection')` 返回的是
             * `{ id, key, name, type, level, parent }` 描述对象，**不是** Collection 实例。
             * 旧代码把这些描述对象直接当 Collection 用，`getChildItems` 不存在会抛错并被
             * 静默吞掉，结果「含子收藏夹」只剩当前收藏夹的直接条目。这里按 id（退 key）解析。
             */
            let resolved: RuntimeCollection | false = false;
            if (typeof entry === 'number') {
              resolved = collectionsApi.get(entry);
            } else if (typeof (entry as RuntimeCollection).getChildItems === 'function') {
              // 兼容旧版/测试里直接返回 Collection 实例的情况。
              resolved = entry as RuntimeCollection;
            } else if (entry && typeof (entry as { id?: number }).id === 'number') {
              resolved = collectionsApi.get((entry as { id: number }).id);
              if (!resolved && typeof (entry as { key?: string }).key === 'string') {
                resolved = await collectionsApi.getByLibraryAndKeyAsync(
                  collection.libraryId,
                  (entry as { key: string }).key,
                );
              }
            }
            if (resolved) descendants.push(resolved);
          }
        } catch {
          descendants = [];
        }
        if (descendants.length) {
          for (const child of descendants) await collect(child);
        } else {
          // 没有 getDescendents 时用父指针拼树（parentID 优先，退 parentKey）。
          let walked = false;
          if (all.length) {
            const idByKey = new Map(all.map((entry) => [entry.key, entry.id] as const));
            const children = new Map<number, RuntimeCollection[]>();
            for (const entry of all) {
              let parentId = typeof entry.parentID === 'number' ? entry.parentID : null;
              if (parentId === null) {
                const parentKey = (entry as RuntimeCollection & { parentKey?: unknown }).parentKey;
                if (typeof parentKey === 'string') parentId = idByKey.get(parentKey) ?? null;
              }
              if (parentId === null) continue;
              const list = children.get(parentId) ?? [];
              list.push(entry);
              children.set(parentId, list);
            }
            if (children.has(found.id)) {
              walked = true;
              const queue: RuntimeCollection[] = [...(children.get(found.id) ?? [])];
              while (queue.length) {
                const next = queue.shift() as RuntimeCollection;
                await collect(next);
                queue.push(...(children.get(next.id) ?? []));
              }
            }
          }
          if (!walked) {
            // 老版本没有父指针数据时退回 childCollections 递归。
            const queue: RuntimeCollection[] = [found];
            while (queue.length) {
              const current = queue.shift() as RuntimeCollection;
              await ensureLoaded(current);
              let kids: Array<RuntimeCollection | number> = [];
              try {
                kids = current.getChildCollections?.(false, false) ?? [];
              } catch {
                kids = [];
              }
              for (const child of kids) {
                const resolved = typeof child === 'number' ? collectionsApi!.get(child) : child;
                if (resolved && !visited.has(resolved.id)) queue.push(resolved);
              }
            }
          }
        }
      }
      const refs: ItemRef[] = [];
      // 同一篇可能同时属于父收藏夹和子收藏夹：Zotero 列表只显示一次，这里也要去重，
      // 否则「含子收藏夹」时插件列出的条数会多于右侧实际条目数。
      const seenItems = new Set<number>();
      for (const id of itemIds) {
        if (seenItems.has(id)) continue;
        seenItems.add(id);
        const ready = await itemsApi.getAsync(id);
        const item = Array.isArray(ready) ? ready[0] : ready;
        if (!item || item.deleted) continue;
        if (!item.isRegularItem()) continue;
        refs.push({ libraryId: item.libraryID, itemKey: item.key });
      }
      return succeeded(refs, collectionProvenance(ctx, includeSubcollections ? '含子收藏夹' : '仅当前收藏夹'));
    },

    async memberships(item, ctx) {
      const record = await itemsApi.getByLibraryAndKeyAsync(item.libraryId, item.itemKey);
      if (!record) return notFound<CollectionRef[]>([], '条目不在库中');
      const result: CollectionRef[] = [];
      for (const id of record.getCollections()) {
        const collection = collectionsApi.get(id);
        if (collection) result.push({ libraryId: collection.libraryID, collectionKey: collection.key });
      }
      return succeeded(result, collectionProvenance(ctx, '条目所属收藏夹'));
    },
  };
}
