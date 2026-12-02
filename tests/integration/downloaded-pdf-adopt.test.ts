import assert from 'node:assert/strict';
import test from 'node:test';
import {
  adoptRecognizedDownload,
  countPdfAttachments,
  countWorkPdfs,
} from '../../src/app/adapters/downloaded-pdf-adopt.js';
import { STAGING_TAG } from '../../src/app/adapters/staging-search.js';
import type { RuntimeItem, RuntimeZotero } from '../../src/app/runtime.js';

interface FakeItem {
  id: number;
  key: string;
  libraryID: number;
  itemType: 'journalArticle' | 'attachment';
  deleted: boolean;
  parentItemID: number | null;
  attachmentContentType: string | null;
  doi: string;
  tags: string[];
  getField(field: string): string;
  getAttachments(): number[];
  loadDataType(type: string): Promise<void>;
  isRegularItem(): boolean;
  isAttachment(): boolean;
  getTags(): Array<{ tag: string }>;
  removeTag(tag: string): boolean;
  saveTx(): Promise<number>;
}

interface FakeSpec {
  id: number;
  type?: 'regular' | 'attachment';
  doi?: string;
  parent?: number | null;
  contentType?: string;
  tags?: string[];
  deleted?: boolean;
}

class FakeWorld {
  readonly items = new Map<number, FakeItem>();
  readonly log: string[] = [];

  add(spec: FakeSpec): FakeItem {
    const item: FakeItem = {
      id: spec.id,
      key: `K${spec.id}`,
      libraryID: 1,
      itemType: spec.type === 'attachment' ? 'attachment' : 'journalArticle',
      deleted: spec.deleted ?? false,
      parentItemID: spec.parent ?? null,
      attachmentContentType:
        spec.type === 'attachment' ? (spec.contentType ?? 'application/pdf') : null,
      doi: spec.doi ?? '',
      tags: [...(spec.tags ?? [])],
      getField: (field: string) => (field === 'DOI' ? item.doi : ''),
      getAttachments: () =>
        [...this.items.values()]
          .filter((candidate) => candidate.parentItemID === item.id && candidate.itemType === 'attachment')
          .map((candidate) => candidate.id),
      loadDataType: async () => undefined,
      isRegularItem: () => item.itemType !== 'attachment',
      isAttachment: () => item.itemType === 'attachment',
      getTags: () => item.tags.map((tag: string) => ({ tag })),
      removeTag: (tag: string) => {
        const before = item.tags.length;
        item.tags = item.tags.filter((entry: string) => entry !== tag);
        return item.tags.length !== before;
      },
      saveTx: async () => {
        this.log.push(`save:${item.id}`);
        return item.id;
      },
    } satisfies FakeItem;
    this.items.set(spec.id, item);
    return item;
  }

  private readonly itemsApi = {
    getAsync: async (idOrIds: number | number[]): Promise<unknown> => {
      if (Array.isArray(idOrIds)) return idOrIds.map((id) => this.items.get(id) ?? null);
      return this.items.get(idOrIds) ?? null;
    },
    getByLibraryAndKeyAsync: async (_libraryID: number, key: string): Promise<unknown> =>
      [...this.items.values()].find((item) => item.key === key) ?? null,
    merge: async (master: unknown, others: unknown[]): Promise<void> => {
      const target = master as FakeItem;
      this.log.push(`merge:${target.id}`);
      for (const other of others as FakeItem[]) {
        for (const candidate of this.items.values()) {
          if (candidate.parentItemID === other.id) candidate.parentItemID = target.id;
        }
        other.deleted = true;
      }
    },
    trashTx: async (ids: number | number[]): Promise<void> => {
      const list = Array.isArray(ids) ? ids : [ids];
      this.log.push(`trash:${list.join(',')}`);
      for (const id of list) {
        const item = this.items.get(id);
        if (item) item.deleted = true;
      }
    },
  };

  zotero(): RuntimeZotero {
    const world = this;
    class FakeSearch {
      libraryID = 0;
      readonly conditions: Array<{ condition: string; operator: string; value: unknown }> = [];
      addCondition(condition: string, operator: string, value: unknown): void {
        this.conditions.push({ condition, operator, value });
      }
      async search(): Promise<number[]> {
        return [...world.items.values()]
          .filter((item) => {
            for (const entry of this.conditions) {
              if (entry.condition !== 'DOI') continue;
              if (item.doi !== entry.value) return false;
            }
            return true;
          })
          .map((item) => item.id);
      }
    }
    return { Items: this.itemsApi, Search: FakeSearch } as unknown as RuntimeZotero;
  }
}

test('识别出的副本并回已有的同 DOI 条目：PDF 挂到原条目，副本进回收站，待合并标签摘掉', async () => {
  const world = new FakeWorld();
  const existing = world.add({ id: 400, doi: '10.1/abc' });
  const recognized = world.add({ id: 501, doi: '10.1/abc' });
  const attachment = world.add({ id: 500, type: 'attachment', parent: 501, tags: [STAGING_TAG] });
  const zotero = world.zotero();

  const outcome = await adoptRecognizedDownload(zotero, attachment as unknown as RuntimeItem, {
    preferredIds: new Set([400]),
  });

  assert.equal(outcome, 'attached');
  assert.equal(attachment.parentItemID, 400);
  assert.equal(recognized.deleted, true);
  assert.equal(attachment.tags.includes(STAGING_TAG), false);
  assert.equal(await countPdfAttachments(zotero, existing as unknown as RuntimeItem), 1);
  assert.ok(world.log.includes('merge:400'));
});

test('已有同 DOI 条目本来就有 PDF 时，丢弃这份重复下载，不重复合并', async () => {
  const world = new FakeWorld();
  const existing = world.add({ id: 400, doi: '10.1/abc' });
  world.add({ id: 700, type: 'attachment', parent: 400 });
  const recognized = world.add({ id: 501, doi: '10.1/abc' });
  world.add({ id: 500, type: 'attachment', parent: 501, tags: [STAGING_TAG] });
  const zotero = world.zotero();

  const outcome = await adoptRecognizedDownload(zotero, world.items.get(500) as unknown as RuntimeItem);

  assert.equal(outcome, 'dropped');
  assert.equal(recognized.deleted, true);
  assert.equal(world.log.some((entry) => entry.startsWith('merge:')), false);
  assert.equal(await countPdfAttachments(zotero, existing as unknown as RuntimeItem), 1);
});

test('同一 DOI 有多个候选时，优先挂到本次任务正在处理的条目上', async () => {
  const world = new FakeWorld();
  world.add({ id: 400, doi: '10.1/abc' });
  const preferred = world.add({ id: 450, doi: '10.1/abc' });
  const recognized = world.add({ id: 501, doi: '10.1/abc' });
  const attachment = world.add({ id: 500, type: 'attachment', parent: 501 });
  const zotero = world.zotero();

  const outcome = await adoptRecognizedDownload(zotero, attachment as unknown as RuntimeItem, {
    preferredIds: new Set([450]),
  });

  assert.equal(outcome, 'attached');
  assert.equal(attachment.parentItemID, preferred.id);
  assert.equal(recognized.deleted, true);
});

test('识别失败（没有 DOI）或文库里没有同 DOI 条目时不动，留给全文待合并流程', async () => {
  const world = new FakeWorld();
  const standalone = world.add({ id: 500, type: 'attachment', tags: [STAGING_TAG] });
  const zotero = world.zotero();
  assert.equal(await adoptRecognizedDownload(zotero, standalone as unknown as RuntimeItem), 'none');
  assert.equal(standalone.tags.includes(STAGING_TAG), true);

  const recognized = world.add({ id: 501, doi: '10.1/only-new' });
  const attached = world.add({ id: 502, type: 'attachment', parent: 501 });
  assert.equal(await adoptRecognizedDownload(zotero, attached as unknown as RuntimeItem), 'none');
  assert.equal(recognized.deleted, false);
});

test('按整篇文献统计 PDF：同 DOI 的副本条目也算，条目被合并后仍能统计到', async () => {
  const world = new FakeWorld();
  const item = world.add({ id: 400, doi: '10.1/abc' });
  world.add({ id: 401, doi: '10.1/abc' });
  world.add({ id: 500, type: 'attachment', parent: 401 });
  const zotero = world.zotero();

  assert.equal(await countWorkPdfs(zotero, item as unknown as RuntimeItem), 1);

  // 原条目本身进回收站（被合并到别处）后，仍按 DOI 统计到主条目上的那份 PDF。
  const trashed = world.add({ id: 402, doi: '10.1/merged', deleted: true });
  world.add({ id: 403, doi: '10.1/merged' });
  world.add({ id: 501, type: 'attachment', parent: 403 });
  assert.equal(await countWorkPdfs(zotero, trashed as unknown as RuntimeItem), 1);
});

test('没有 DOI 时只看条目自己的 PDF', async () => {
  const world = new FakeWorld();
  const item = world.add({ id: 400 });
  world.add({ id: 500, type: 'attachment', parent: 400 });
  const zotero = world.zotero();
  assert.equal(await countWorkPdfs(zotero, item as unknown as RuntimeItem), 1);
});
