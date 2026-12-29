import assert from 'node:assert/strict';
import test from 'node:test';
import {
  adoptDownloadByTextDoi,
  adoptRecognizedDownload,
  countPdfAttachments,
  countWorkPdfs,
  extractDoiFromText,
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
  /** 附件 item id 在 getFullText 时返回的 PDF 正文（缺省表示抽不出文本）。 */
  readonly pdfText = new Map<number, string>();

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
              if (entry.operator === 'is') {
                if (item.doi !== entry.value) return false;
              } else if (entry.operator === 'contains') {
                if (!item.doi.toLowerCase().includes(String(entry.value).toLowerCase())) return false;
              } else if (entry.operator === 'beginsWith') {
                if (!item.doi.toLowerCase().startsWith(String(entry.value).toLowerCase())) return false;
              }
            }
            return true;
          })
          .map((item) => item.id);
      }
    }
    return {
      Items: this.itemsApi,
      Search: FakeSearch,
      PDFWorker: {
        getFullText: async (itemID: number) => {          const text = world.pdfText.get(itemID);
          if (text === undefined) throw new Error('没有可抽取的文本');
          return { text };
        },
      },
    } as unknown as RuntimeZotero;
  }
}

test('识别出的副本并回已有的同 DOI 条目：PDF 挂到原条目，副本进回收站，待合并标签摘掉', async () => {
  const world = new FakeWorld();
  const existing = world.add({ id: 400, doi: '10.1/abc' });
  const recognized = world.add({ id: 501, doi: '10.1/abc' });
  const attachment = world.add({ id: 500, type: 'attachment', parent: 501, tags: [STAGING_TAG] });
  const zotero = world.zotero();

  const targets: Array<{ libraryId: number; itemKey: string }> = [];
  const outcome = await adoptRecognizedDownload(zotero, attachment as unknown as RuntimeItem, {
    preferredIds: new Set([400]),
    onAdoptTarget: (target) => targets.push(target),
  });

  assert.equal(outcome, 'attached');
  assert.equal(attachment.parentItemID, 400);
  assert.equal(recognized.deleted, true);
  assert.equal(attachment.tags.includes(STAGING_TAG), false);
  assert.equal(await countPdfAttachments(zotero, existing as unknown as RuntimeItem), 1);
  assert.ok(world.log.includes('merge:400'));
  assert.deepEqual(targets, [{ libraryId: 1, itemKey: 'K400' }], '归位后立即回报目标条目');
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

test('丢弃重复下载时也回报目标条目（用于立刻把该行标完成）', async () => {
  const world = new FakeWorld();
  world.add({ id: 400, doi: '10.1/abc' });
  world.add({ id: 700, type: 'attachment', parent: 400 });
  world.add({ id: 501, doi: '10.1/abc' });
  world.add({ id: 500, type: 'attachment', parent: 501 });
  const targets: Array<{ libraryId: number; itemKey: string }> = [];

  const outcome = await adoptRecognizedDownload(world.zotero(), world.items.get(500) as unknown as RuntimeItem, {
    onAdoptTarget: (target) => targets.push(target),
  });

  assert.equal(outcome, 'dropped');
  assert.deepEqual(targets, [{ libraryId: 1, itemKey: 'K400' }]);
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

test('从 PDF 正文取 DOI：去掉尾部标点并统一小写', () => {
  assert.equal(extractDoiFromText('引用格式：https://doi.org/10.1016/J.ABC.2021.168506.'), '10.1016/j.abc.2021.168506');
  assert.equal(extractDoiFromText('DOI: 10.1000/xyz)'), '10.1000/xyz');
  assert.equal(extractDoiFromText('没有 DOI 的扫描件'), null);
  assert.equal(extractDoiFromText(''), null);
});

test('PDF 正文 DOI 命中已有条目：直接把附件挂过去，不新建条目也不走识别器', async () => {
  const world = new FakeWorld();
  const existing = world.add({ id: 400, doi: '10.1016/j.abc.2021.168506' });
  const attachment = world.add({ id: 500, type: 'attachment', tags: [STAGING_TAG] });
  world.pdfText.set(500, 'Optik 252 (2022) 168506\nhttps://doi.org/10.1016/j.abc.2021.168506');

  const outcome = await adoptDownloadByTextDoi(world.zotero(), attachment as unknown as RuntimeItem, {
    preferredIds: new Set([400]),
  });

  assert.equal(outcome, 'attached');
  assert.equal(attachment.parentItemID, existing.id);
  assert.equal(attachment.tags.includes(STAGING_TAG), false);
  assert.equal(await countPdfAttachments(world.zotero(), existing as unknown as RuntimeItem), 1);
  assert.equal(world.log.some(entry => entry.startsWith('merge:')), false);
});

test('PDF 正文 DOI 命中但目标条目已有 PDF：丢弃这份重复下载', async () => {
  const world = new FakeWorld();
  const existing = world.add({ id: 400, doi: '10.1016/j.abc.2021.168506' });
  world.add({ id: 700, type: 'attachment', parent: 400 });
  const attachment = world.add({ id: 500, type: 'attachment', tags: [STAGING_TAG] });
  world.pdfText.set(500, 'DOI 10.1016/j.abc.2021.168506');

  const outcome = await adoptDownloadByTextDoi(world.zotero(), attachment as unknown as RuntimeItem);

  assert.equal(outcome, 'dropped');
  assert.equal(attachment.deleted, true);
  assert.equal(await countPdfAttachments(world.zotero(), existing as unknown as RuntimeItem), 1);
});

test('PDF 正文 DOI 与条目 DOI 大小写不一致时仍能自动归位', async () => {
  const world = new FakeWorld();
  const existing = world.add({ id: 400, doi: '10.3788/AOS202141.0823006' });
  const attachment = world.add({ id: 500, type: 'attachment', tags: [STAGING_TAG] });
  world.pdfText.set(500, '光学学报 2021\n中图分类号 O436 doi:10.3788/AOS202141.0823006');

  const outcome = await adoptDownloadByTextDoi(world.zotero(), attachment as unknown as RuntimeItem);

  assert.equal(outcome, 'attached');
  assert.equal(attachment.parentItemID, existing.id);
  assert.equal(attachment.tags.includes(STAGING_TAG), false);
});

test('DOI 模糊召回的前缀条目不会误挂，仍归位到精确同 DOI 的条目', async () => {
  const world = new FakeWorld();
  const exact = world.add({ id: 400, doi: '10.1000/ABC' });
  const prefix = world.add({ id: 450, doi: '10.1000/ABCDEF' });
  const attachment = world.add({ id: 500, type: 'attachment', tags: [STAGING_TAG] });
  world.pdfText.set(500, 'https://doi.org/10.1000/abc');

  const outcome = await adoptDownloadByTextDoi(world.zotero(), attachment as unknown as RuntimeItem, {
    preferredIds: new Set([prefix.id]),
  });

  assert.equal(outcome, 'attached');
  assert.equal(attachment.parentItemID, exact.id);
});

test('PDF 抽不出文本或 DOI 不在文库：返回 unknown，交给识别器', async () => {
  const world = new FakeWorld();
  const scanned = world.add({ id: 500, type: 'attachment' });
  assert.equal(await adoptDownloadByTextDoi(world.zotero(), scanned as unknown as RuntimeItem), 'unknown');

  const unknownPaper = world.add({ id: 501, type: 'attachment' });
  world.pdfText.set(501, 'DOI 10.9999/not-in-library');
  assert.equal(await adoptDownloadByTextDoi(world.zotero(), unknownPaper as unknown as RuntimeItem), 'unknown');
  assert.equal(unknownPaper.parentItemID, null);
});
