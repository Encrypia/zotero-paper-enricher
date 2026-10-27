import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createWorkIdentity,
  identityAllowsAutomaticWrite,
  itemRefKey,
  type CollectionRef,
  type ItemRef,
  type WorkIdentity,
} from '../../src/contracts/index.js';
import { createNullLogger, type JobContext } from '../../src/contracts/index.js';
import { createPaperEnricherApp, type PaperEnricherApp } from '../../src/app/composition.js';
import { createFakeZotero, type FakeHttpHandler, type FakeItemInit, type FakeZotero } from './helpers/fake-runtime.js';

const FIXED_NOW = '2026-01-05T08:30:00.000Z';

function makeContext(): JobContext {
  const controller = new AbortController();
  return {
    jobId: 'test-job',
    signal: controller.signal,
    logger: createNullLogger(),
    reportProgress() {},
    now: () => FIXED_NOW,
  };
}

interface ScenarioOptions {
  items?: FakeItemInit[];
  collections?: Array<{ key: string; name: string; itemKeys?: string[] }>;
  libraries?: Array<{ libraryID: number; editable?: boolean }>;
  http?: FakeHttpHandler;
  pdfText?: Record<string, string>;
}

function scenario(options: ScenarioOptions = {}): { app: PaperEnricherApp; zotero: FakeZotero } {
  const zotero = createFakeZotero({
    items: options.items,
    collections: options.collections,
    libraries: options.libraries,
    http: options.http ?? (() => undefined),
    pdfText: options.pdfText,
  });
  const app = createPaperEnricherApp({ zotero, inMemory: true, logLevel: 'error', now: () => FIXED_NOW });
  return { app, zotero };
}

const CROSSREF_BASE = 'https://api.crossref.org/works/';

function crossrefHandler(doi: string, abstract: string): FakeHttpHandler {
  return (_method, url) => {
    if (!url.startsWith(CROSSREF_BASE)) return { status: 404 };
    const requested = decodeURIComponent(url.slice(CROSSREF_BASE.length));
    if (requested !== doi) return { status: 404 };
    return {
      status: 200,
      body: { message: { DOI: doi, abstract: `<jats:p>${abstract}</jats:p>` } },
    };
  };
}

test('场景 · 仅摘要：Crossref 命中后写入 abstractNote，只补空值', async (t) => {
  const abstractText =
    'This paper studies how paper enrichment pipelines behave when only an abstract is available, and reports a deterministic evaluation on a small curated sample.';
  const { app, zotero } = scenario({
    items: [
      {
        key: 'ABS1',
        fields: { title: '仅摘要论文', DOI: '10.1234/only-abstract', date: '2019-03-01', abstractNote: '' },
        creators: [{ firstName: 'San', lastName: 'Zhang', creatorType: 'author' }],
      },
    ],
    http: crossrefHandler('10.1234/only-abstract', abstractText),
  });
  t.after(async () => {
    await app.stop();
  });
  const ctx = makeContext();
  const ref: ItemRef = { libraryId: 1, itemKey: 'ABS1' };

  const identity = await app.services.identity.resolve(ref, ctx);
  assert.equal(identity.status, 'success');
  assert.equal(identity.value?.doi, '10.1234/only-abstract');
  assert.ok(identity.value?.matchedBy.includes('doi'));

  const found = await app.services.abstract.findAbstract(identity.value as WorkIdentity, ctx);
  assert.equal(found.status, 'success', JSON.stringify(found.attempts));
  assert.ok(found.value?.text.includes('paper enrichment pipelines'));
  assert.equal(found.value?.needsReview, false);

  const write = await app.services.storage.writeAbstract(
    {
      item: ref,
      expectedCurrentValue: null,
      text: found.value?.text as string,
      provenance: found.value?.provenance as never,
      userConfirmed: true,
    },
    ctx,
  );
  assert.equal(write.status, 'success');
  assert.equal(write.value?.status, 'written');
  const stored = zotero.findItem('ABS1');
  assert.equal(stored?.getField('abstractNote'), found.value?.text);
  assert.equal(stored?.saveCount, 1);

  // 再写一次：已有摘要且未经用户确认时必须保留原值。
  const again = await app.services.storage.writeAbstract(
    {
      item: ref,
      expectedCurrentValue: found.value?.text as string,
      text: 'Another abstract text that is definitely long enough to pass the minimum length rule.',
      provenance: found.value?.provenance as never,
      userConfirmed: false,
    },
    ctx,
  );
  assert.equal(again.value?.status, 'skipped');
  assert.match(String(again.value?.reason ?? ''), /已有摘要/);
  assert.equal(stored?.getField('abstractNote'), found.value?.text);
});

test('场景 · 仅 PDF：本地附件可抽取文本并生成材料', async (t) => {
  const pdfBody =
    'Abstract\nWe present a local-PDF-only pipeline. '.repeat(30) +
    '\n1. Introduction\nOnly the local attachment is available in this scenario. '.repeat(20);
  const { app, zotero } = scenario({
    items: [
      {
        key: 'PDF1',
        fields: { title: '只有本地 PDF', date: '2022-05-01' },
        creators: [{ firstName: 'Wu', lastName: 'Wang', creatorType: 'author' }],
        attachments: [{ key: 'ATT1', contentType: 'application/pdf', fileExists: true }],
      },
    ],
    pdfText: { ATT1: pdfBody },
  });
  t.after(async () => {
    await app.stop();
  });
  const ctx = makeContext();
  const ref: ItemRef = { libraryId: 1, itemKey: 'PDF1' };

  const identity = await app.services.identity.resolve(ref, ctx);
  assert.equal(identity.status, 'success');

  const fulltext = await app.services.fulltext.findFulltext(identity.value as WorkIdentity, ctx);
  assert.equal(fulltext.status, 'success', JSON.stringify(fulltext.attempts));
  assert.equal(fulltext.value?.source, 'local_attachment');
  assert.equal(fulltext.value?.attachment?.itemKey, 'ATT1');

  const extracted = await app.services.fulltext.extractText(
    { attachment: { libraryId: 1, itemKey: 'ATT1' }, maxPages: 3 },
    ctx,
  );
  assert.equal(extracted.status, 'success', extracted.note ?? extracted.error?.message ?? '');
  assert.ok((extracted.value?.fragments.length ?? 0) > 0);
  assert.equal(extracted.value?.ocrRequired, false);

  const pdfSource = app.pdfText;
  const firstPages = await pdfSource.readFirstPages(ref, 3, ctx);
  assert.equal(firstPages.status, 'success');
  assert.ok((firstPages.value?.characterCount ?? 0) > 100);

  // 身份 + 附件文本 → 材料标记全文可用（不走网络）。
  const material = await app.services.fulltext.extractText(
    { attachment: { libraryId: 1, itemKey: 'ATT1' }, maxPages: null },
    ctx,
  );
  assert.ok(material.value);
  assert.equal(zotero.httpCalls.length, 0, '仅 PDF 场景不应发起任何网络请求');
});

test('场景 · 无 DOI：只按题名匹配时置信度受限且摘要不自动写入', async (t) => {
  const { app, zotero } = scenario({
    items: [
      {
        key: 'NODOI',
        fields: { title: '没有标识符的中文论文', date: '2018-01-01' },
        creators: [{ firstName: '三', lastName: '张', creatorType: 'author' }],
      },
    ],
  });
  t.after(async () => {
    await app.stop();
  });
  const ctx = makeContext();
  const ref: ItemRef = { libraryId: 1, itemKey: 'NODOI' };

  const identity = await app.services.identity.resolve(ref, ctx);
  assert.equal(identity.status, 'success');
  const value = identity.value as WorkIdentity;
  assert.equal(value.doi, null);
  assert.ok(value.matchedBy.includes('title_author_year'));
  assert.ok(
    !value.matchedBy.some((field) => ['doi', 'pmid', 'arxiv', 'openalex', 'semantic_scholar'].includes(field)),
    '没有强标识符',
  );
  assert.ok(value.matchConfidence < 0.9, '没有强标识符时不得达到自动写入阈值');
  assert.equal(identityAllowsAutomaticWrite(value), false, '仅题名信息不足以自动写入');

  const found = await app.services.abstract.findAbstract(
    value,
    ctx,
  );
  assert.notEqual(found.status, 'success');
  const crossrefAttempt = found.attempts.find((attempt) => attempt.provider === 'crossref');
  assert.ok(crossrefAttempt, 'Crossref 必须留下尝试记录');
  assert.equal(crossrefAttempt?.status, 'not_requested');
  assert.equal(zotero.findItem('NODOI')?.saveCount, 0);
});

test('场景 · 中文扫描件：无文本层时如实标记需要 OCR', async (t) => {
  const { app, zotero } = scenario({
    items: [
      {
        key: 'SCAN1',
        fields: { title: '中文扫描件论文', DOI: '10.1234/scan', date: '2015-01-01' },
        creators: [{ firstName: '四', lastName: '李', creatorType: 'author' }],
        attachments: [{ key: 'SCANATT', contentType: 'application/pdf', fileExists: true }],
      },
    ],
    // 没有 pdfText 条目 → PDFWorker 抛错 → 无文本层。
  });
  t.after(async () => {
    await app.stop();
  });
  const ctx = makeContext();
  const extracted = await app.services.fulltext.extractText(
    { attachment: { libraryId: 1, itemKey: 'SCANATT' }, maxPages: 3 },
    ctx,
  );
  assert.equal(extracted.status, 'not_found');
  assert.match(String(extracted.note ?? ''), /文本层|OCR|扫描件/);

  const pdfSource = app.pdfText;
  const firstPages = await pdfSource.readFirstPages({ libraryId: 1, itemKey: 'SCAN1' }, 3, ctx);
  assert.equal(firstPages.status, 'not_found');
  assert.match(String(firstPages.note ?? ''), /文本层|OCR|扫描件/);
  assert.equal(zotero.findItem('SCAN1')?.saveCount, 0);
});

test('场景 · 重复条目：同 DOI 已存在时转为 linked_existing，不新建条目', async (t) => {
  const { app, zotero } = scenario({
    items: [
      {
        key: 'DUP1',
        fields: { title: '重复论文', DOI: '10.1234/dup', date: '2020-01-01' },
        creators: [{ firstName: 'Wu', lastName: 'Zhao', creatorType: 'author' }],
      },
    ],
    collections: [{ key: 'COL1', name: '目标收藏夹' }],
  });
  t.after(async () => {
    await app.stop();
  });
  const ctx = makeContext();
  const before = zotero.items.length;
  const identity = createWorkIdentity({
    doi: '10.1234/dup',
    title: '重复论文',
    authors: ['Wu Zhao'],
    year: 2020,
    matchedBy: ['doi'],
    matchConfidence: 1,
  });
  const target: CollectionRef = { libraryId: 1, collectionKey: 'COL1' };
  const added = await app.services.storage.addItemFromIdentity(identity, target, ctx);
  assert.equal(added.status, 'success');
  assert.equal(added.value?.status, 'linked_existing');
  assert.equal(itemRefKey(added.value?.item ?? null), '1/DUP1');
  assert.equal(zotero.items.length, before, '不得新建条目');
});

test('场景 · 多页引文：按游标翻页并去重', async (t) => {
  const pageOne = {
    id: 'https://openalex.org/W100',
    doi: 'https://doi.org/10.1234/citing-1',
    title: 'Citing Work One',
    publication_year: 2021,
  };
  const pageTwo = {
    id: 'https://openalex.org/W101',
    doi: 'https://doi.org/10.1234/citing-2',
    title: 'Citing Work Two',
    publication_year: 2022,
  };
  const handler: FakeHttpHandler = (_method, url) => {
    if (url.startsWith('https://api.openalex.org/works/')) {
      return { status: 200, body: { id: 'https://openalex.org/W999', doi: 'https://doi.org/10.1234/root' } };
    }
    if (url.startsWith('https://api.openalex.org/works?filter=cites:')) {
      if (url.includes('cursor=c2')) {
        return { status: 200, body: { results: [pageTwo], meta: { count: 2, next_cursor: null } } };
      }
      return { status: 200, body: { results: [pageOne], meta: { count: 2, next_cursor: 'c2' } } };
    }
    return { status: 404 };
  };
  const { app, zotero } = scenario({
    items: [
      {
        key: 'CIT1',
        fields: { title: '被引论文', DOI: '10.1234/root', date: '2020-01-01' },
        creators: [{ firstName: 'A', lastName: 'Author', creatorType: 'author' }],
      },
    ],
    http: handler,
  });
  t.after(async () => {
    await app.stop();
  });
  const ctx = makeContext();
  const identity = await app.services.identity.resolve({ libraryId: 1, itemKey: 'CIT1' }, ctx);
  const result = await app.services.citations.fetchEdges(
    identity.value as WorkIdentity,
    'citations',
    { depth: 1, maxEdges: 100 },
    ctx,
  );
  assert.equal(result.value?.edges.length, 2, JSON.stringify(result.attempts));
  assert.equal(result.status, 'partial', '其它来源 404 → 结果必须标为部分完成并说明');
  assert.ok(result.value?.coverage.some((coverage) => coverage.exhausted === true));
  const pageRequests = zotero.httpCalls.filter((call) => call.url.includes('cursor='));
  assert.equal(pageRequests.length, 2, '必须跟随 next_cursor 抓两页');
});

test('场景 · 限流：429 记为 rate_limited 并在本批次跳过该来源', async (t) => {
  const handler: FakeHttpHandler = (_method, url) => {
    if (url.startsWith('https://api.openalex.org/')) return { status: 429 };
    return { status: 404 };
  };
  const { app, zotero } = scenario({
    items: [
      {
        key: 'RL1',
        fields: { title: '限流论文', DOI: '10.1234/rate', date: '2020-01-01' },
        creators: [{ firstName: 'A', lastName: 'Author', creatorType: 'author' }],
      },
    ],
    http: handler,
  });
  t.after(async () => {
    await app.stop();
  });
  const ctx = makeContext();
  const identity = await app.services.identity.resolve({ libraryId: 1, itemKey: 'RL1' }, ctx);
  const work = identity.value as WorkIdentity;

  const first = await app.services.citations.fetchEdges(work, 'citations', { depth: 1, maxEdges: 50 }, ctx);
  // 断点续抓语义（0.3.80 起）：单一来源 429 不再让整体判失败——另一来源 404 已明确没有记录，
  // 结果是 partial，并在 note 里说明 rate_limited；限流来源会被标记为本次任务内跳过。
  assert.equal(first.status, 'partial');
  assert.match(String(first.note ?? ''), /rate_limited/);
  assert.equal(first.error, null);

  const openAlexCalls = zotero.httpCalls.filter((call) => call.url.startsWith('https://api.openalex.org/')).length;
  const second = await app.services.citations.fetchEdges(work, 'citations', { depth: 1, maxEdges: 50 }, ctx);
  assert.notEqual(second.status, 'success');
  const afterCalls = zotero.httpCalls.filter((call) => call.url.startsWith('https://api.openalex.org/')).length;
  assert.equal(afterCalls, openAlexCalls, '限流后同一进程内不再请求该来源');
});

test('场景 · 只读文库：写入返回 denied 且不触碰条目', async (t) => {
  const { app, zotero } = scenario({
    libraries: [
      { libraryID: 1, editable: true },
      { libraryID: 2, editable: false },
    ],
    items: [
      {
        libraryId: 2,
        key: 'RO1',
        fields: { title: '只读文库论文', DOI: '10.1234/readonly', date: '2020-01-01', abstractNote: '' },
        creators: [{ firstName: 'A', lastName: 'Author', creatorType: 'author' }],
      },
    ],
  });
  t.after(async () => {
    await app.stop();
  });
  const ctx = makeContext();
  const ref: ItemRef = { libraryId: 2, itemKey: 'RO1' };
  const write = await app.services.storage.writeAbstract(
    {
      item: ref,
      expectedCurrentValue: null,
      text: 'A sufficiently long abstract text that should never be written into a read-only library.',
      provenance: {
        provider: 'crossref',
        sourceUrl: 'https://api.crossref.org/works/10.1234/readonly',
        fetchedAt: FIXED_NOW,
        schemaVersion: '1.0.0',
        method: 'api',
        note: null,
      },
      userConfirmed: true,
    },
    ctx,
  );
  assert.equal(write.status, 'success');
  assert.equal(write.value?.status, 'denied');
  assert.equal(zotero.findItem('RO1')?.saveCount, 0, '只读文库不得发生写入');
});

test('场景 · 用户并发修改：写入前重查发现变更时返回 conflict', async (t) => {
  const { app, zotero } = scenario({
    items: [
      {
        key: 'CC1',
        fields: { title: '并发修改论文', DOI: '10.1234/concurrent', date: '2020-01-01', abstractNote: '' },
        creators: [{ firstName: 'A', lastName: 'Author', creatorType: 'author' }],
      },
    ],
  });
  t.after(async () => {
    await app.stop();
  });
  const ctx = makeContext();
  const ref: ItemRef = { libraryId: 1, itemKey: 'CC1' };
  // 用户在预览之后手动填了摘要（绕过插件写入路径）。
  const item = zotero.findItem('CC1');
  assert.ok(item);
  item.fields.set('abstractNote', '用户自己写的摘要内容，长度足够但必须被保留。');

  const write = await app.services.storage.writeAbstract(
    {
      item: ref,
      expectedCurrentValue: null,
      text: 'Plugin generated abstract text that must not overwrite the user edit in any case.',
      provenance: {
        provider: 'crossref',
        sourceUrl: null,
        fetchedAt: FIXED_NOW,
        schemaVersion: '1.0.0',
        method: 'api',
        note: null,
      },
      userConfirmed: true,
    },
    ctx,
  );
  assert.equal(write.status, 'success');
  assert.equal(write.value?.status, 'conflict');
  assert.equal(item.getField('abstractNote'), '用户自己写的摘要内容，长度足够但必须被保留。');
  assert.equal(item.saveCount, 0);
});
