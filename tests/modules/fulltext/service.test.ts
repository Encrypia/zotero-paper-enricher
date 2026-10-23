import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { isValidProviderResult, type ProviderResult } from '../../../src/contracts/results.js';
import { createFieldSettings, createProviderSetting } from '../../../src/contracts/settings.js';
import type { CustomHttpSource, ModuleSettings } from '../../../src/contracts/settings.js';
import { createMockSettingsStore, FIXTURE_TIME, fixtureIdentity, fixtureItemRef } from '../../../src/contracts/mocks/index.js';
import { createMockJobContext } from '../../../src/contracts/mocks/index.js';
import {
  attachmentRecord,
  createFakeFileFetcher,
  createFakeFulltextGateway,
  createFakeHttpClient,
  createFulltextService,
  FAKE_PDF_TEXT,
  htmlFixtureBytes,
  isUsableFulltext,
  pdfFixtureBytes,
} from '../../../src/modules/fulltext/index.js';
import type {
  FakeFileResponseSpec,
  FakeFulltextGatewayOptions,
  FakeHttpRoute,
  FulltextServiceConfig,
} from '../../../src/modules/fulltext/index.js';

const DOI_URL = 'https://doi.org/10.1234/example.2026';
const CUSTOM_ENDPOINT = 'https://api.example.test/fulltext?doi=10.1234%2Fexample.2026';
const CUSTOM_PDF_URL = 'https://files.example.test/paper.pdf';

function customSource(patch: Partial<CustomHttpSource> = {}): CustomHttpSource {
  return {
    id: 'c1',
    label: '自定义全文',
    moduleId: 'fulltext',
    field: 'fulltext',
    urlTemplate: 'https://api.example.test/fulltext?doi={doi}',
    method: 'GET',
    headers: {},
    credentialRef: null,
    responsePath: 'data.pdfUrl',
    timeoutMs: 1000,
    enabled: true,
    order: 0,
    ...patch,
  };
}

interface Harness {
  service: ReturnType<typeof createFulltextService>;
  gateway: ReturnType<typeof createFakeFulltextGateway>;
  fetcher: ReturnType<typeof createFakeFileFetcher>;
  http: ReturnType<typeof createFakeHttpClient>;
  ctx: ReturnType<typeof createMockJobContext>;
}

function harness(options: {
  gateway?: FakeFulltextGatewayOptions;
  routes?: Record<string, FakeFileResponseSpec>;
  httpRoutes?: Record<string, FakeHttpRoute>;
  config?: FulltextServiceConfig;
  settings?: ModuleSettings[];
} = {}): Harness {
  const gateway = createFakeFulltextGateway(options.gateway);
  const fetcher = createFakeFileFetcher(options.routes);
  const http = createFakeHttpClient(options.httpRoutes);
  const settings = options.settings ? createMockSettingsStore(options.settings) : undefined;
  const service = createFulltextService({
    gateway,
    fetcher,
    http,
    settings,
    config: { allowNetwork: true, ...options.config },
  });
  return { service, gateway, fetcher, http, ctx: createMockJobContext() };
}

function identityWith(patch: Parameters<typeof fixtureIdentity>[0] = {}) {
  return fixtureIdentity({ item: fixtureItemRef(), ...patch });
}

function assertValid(result: ProviderResult<unknown>): void {
  assert.equal(isValidProviderResult(result), true, JSON.stringify(result));
}

describe('本地附件四态与不重复下载', () => {
  it('已有可读 PDF 时直接返回，不发起任何下载', async () => {
    const h = harness({
      gateway: { attachments: [attachmentRecord(1, 'ATT00001', 'application/pdf', true)] },
      // 即使外部来源可用，也不应再下载：本地 PDF 优先。
      routes: { [DOI_URL]: { contentType: 'application/pdf', bytes: pdfFixtureBytes() } },
    });
    const result = await h.service.findFulltext(identityWith(), h.ctx);
    assertValid(result);
    assert.equal(result.status, 'success');
    assert.equal(isUsableFulltext(result), true);
    assert.equal(result.value?.source, 'local_attachment');
    assert.equal(result.value?.file?.isPdf, true);
    assert.equal(result.value?.attachmentRecordOnly, false);
    assert.equal(result.value?.provenance.provider, 'local_attachment');
    assert.equal(result.value?.provenance.fetchedAt, FIXTURE_TIME);
    assert.equal(h.fetcher.calls.length, 0);
    assert.equal(h.gateway.calls.filter((call) => call.method === 'addFileFromURLs').length, 0);
  });

  it('只有附件记录、文件缺失时继续查找外部版本', async () => {
    const h = harness({
      gateway: { attachments: [attachmentRecord(1, 'ATT00001', 'application/pdf', false)] },
      routes: { [DOI_URL]: { contentType: 'application/pdf', bytes: pdfFixtureBytes() } },
    });
    const result = await h.service.findFulltext(identityWith(), h.ctx);
    assertValid(result);
    assert.equal(result.status, 'success');
    assert.equal(result.value?.provenance.provider, 'doi');
    assert.equal(result.value?.attachmentRecordOnly, false);
    assert.match((result.value?.notes ?? []).join('；'), /没有本地文件/);
    assert.equal(h.fetcher.calls.length, 1);
  });

  it('记录缺失且外部无版本时返回 not_found 并说明原因', async () => {
    const h = harness({ gateway: { attachments: [attachmentRecord(1, 'ATT00001', 'application/pdf', false)] } });
    const result = await h.service.findFulltext(identityWith(), h.ctx);
    assertValid(result);
    assert.equal(result.status, 'not_found');
    assert.match(result.note ?? '', /没有本地文件/);
  });

  it('本地只有非 PDF 附件时说明它不是 PDF，并继续外部查找', async () => {
    const h = harness({ gateway: { attachments: [attachmentRecord(1, 'ATT00002', 'application/zip', true)] } });
    const result = await h.service.findFulltext(identityWith({ doi: null }), h.ctx);
    assertValid(result);
    assert.equal(result.status, 'not_found');
    assert.match(result.note ?? '', /不是 PDF/);
  });

  it('完全没有附件与来源时 not_found，不编造结果', async () => {
    const h = harness();
    const result = await h.service.findFulltext(identityWith({ doi: null }), h.ctx);
    assertValid(result);
    assert.equal(result.status, 'not_found');
    assert.match(result.note ?? '', /未找到可访问全文/);
  });
});

describe('下载内容校验与错误边界', () => {
  it('HTML 登录页被判 invalid_response，终态 not_found 且说明需登录', async () => {
    const h = harness({
      routes: { [DOI_URL]: { contentType: 'text/html', bytes: htmlFixtureBytes() } },
    });
    const result = await h.service.findFulltext(identityWith(), h.ctx);
    assertValid(result);
    assert.equal(result.status, 'not_found');
    assert.equal(result.attempts.length, 1);
    assert.equal(result.attempts[0]?.error?.code, 'invalid_response');
    assert.equal(result.attempts[0]?.error?.httpStatus, 200);
    assert.match(result.note ?? '', /登录页|订阅墙/);
  });

  it('403 明确为 access_denied，并提示需要登录或机构访问', async () => {
    const h = harness({ routes: { [DOI_URL]: { status: 403, bytes: new Uint8Array(0) } } });
    const result = await h.service.findFulltext(identityWith(), h.ctx);
    assertValid(result);
    assert.equal(result.status, 'not_found');
    const error = result.attempts[0]?.error;
    assert.equal(error?.code, 'access_denied');
    assert.equal(error?.skipProviderForJob, true);
    assert.equal(error?.httpStatus, 403);
    assert.match(result.note ?? '', /机构访问/);
  });

  it('下载超时为可重试的 network_timeout，终态 failed', async () => {
    const h = harness({ routes: { [DOI_URL]: { failure: { reason: 'timeout' } } } });
    const result = await h.service.findFulltext(identityWith(), h.ctx);
    assertValid(result);
    assert.equal(result.status, 'failed');
    assert.equal(result.error?.code, 'network_timeout');
    assert.equal(result.error?.retryable, true);
  });

  it('任务已取消时立即返回 cancelled，不发请求', async () => {
    const h = harness({ routes: { [DOI_URL]: { bytes: pdfFixtureBytes(), contentType: 'application/pdf' } } });
    h.ctx.cancel();
    const result = await h.service.findFulltext(identityWith(), h.ctx);
    assertValid(result);
    assert.equal(result.status, 'cancelled');
    assert.equal(h.fetcher.calls.length, 0);
  });

  it('下载进行中取消时终止并返回 cancelled', async () => {
    const h = harness({
      routes: { [DOI_URL]: { delayMs: 60, bytes: pdfFixtureBytes(), contentType: 'application/pdf' } },
    });
    const pending = h.service.findFulltext(identityWith(), h.ctx);
    setTimeout(() => h.ctx.cancel(), 10);
    const result = await pending;
    assertValid(result);
    assert.equal(result.status, 'cancelled');
    assert.equal(result.attempts[0]?.status, 'cancelled');
  });

  it('非 PDF 全文返回 partial 并标注类型', async () => {
    const h = harness({
      routes: {
        [DOI_URL]: { contentType: 'application/epub+zip', bytes: new TextEncoder().encode('PK epub body') },
      },
    });
    const result = await h.service.findFulltext(identityWith(), h.ctx);
    assertValid(result);
    assert.equal(result.status, 'partial');
    assert.equal(result.value?.file?.isPdf, false);
    assert.equal(result.value?.file?.contentType, 'application/epub+zip');
    assert.match(result.note ?? '', /非 PDF/);
    assert.equal(result.value?.file?.pageCount, null);
  });

  it('同一轮并发请求只下载一次（itemKey + provider + urlHash 去重）', async () => {
    const h = harness({
      routes: { [DOI_URL]: { delayMs: 40, bytes: pdfFixtureBytes(), contentType: 'application/pdf' } },
    });
    const identity = identityWith();
    const [first, second] = await Promise.all([
      h.service.findFulltext(identity, h.ctx),
      h.service.findFulltext(identity, h.ctx),
    ]);
    assertValid(first);
    assertValid(second);
    assert.equal(first.status, 'success');
    assert.equal(second.status, 'success');
    assert.equal(h.fetcher.calls.length, 1);
    assert.equal(h.service.inflightCount(), 0);
  });
});

describe('扫描件与文本抽取', () => {
  it('本地 PDF 无文本层时标记 ocrRequired，不假装已 OCR', async () => {
    const h = harness({
      gateway: {
        attachments: [attachmentRecord(1, 'ATT00001', 'application/pdf', true)],
        pdfText: { '1/ATT00001': { text: '   \n\n  ', totalPages: 12, extractedPages: 1 } },
      },
      config: { probeTextLayer: true },
    });
    const result = await h.service.findFulltext(identityWith(), h.ctx);
    assertValid(result);
    assert.equal(result.status, 'success');
    assert.equal(result.value?.ocrRequired, true);
    assert.match((result.value?.notes ?? []).join('；'), /OCR/);
  });

  it('截图式附件抽取返回 not_found + OCR 说明（ocrRequired 不冒充已处理）', async () => {
    const h = harness({
      gateway: { pdfText: { '1/ATT00001': { text: ' ', totalPages: 3, extractedPages: 1 } } },
    });
    const result = await h.service.extractText(
      { attachment: { libraryId: 1, itemKey: 'ATT00001' }, maxPages: null },
      h.ctx,
    );
    assertValid(result);
    assert.equal(result.status, 'not_found');
    assert.match(result.note ?? '', /OCR/);
  });

  it('文本抽取用 fragment 定位、页码为 null，页数只取 PDFWorker 的真实值', async () => {
    const h = harness({
      gateway: { pdfText: { '1/ATT00001': FAKE_PDF_TEXT } },
      config: { fragmentSize: 30, maxFragments: 50 },
    });
    const result = await h.service.extractText(
      { attachment: { libraryId: 1, itemKey: 'ATT00001' }, maxPages: null },
      h.ctx,
    );
    assertValid(result);
    assert.equal(result.status, 'success');
    const value = result.value;
    assert.ok(value);
    assert.equal(value.pageCount, 3);
    assert.ok(value.characterCount > 0);
    assert.ok(value.fragments.length > 1);
    for (const fragment of value.fragments) {
      assert.equal(fragment.locator.kind, 'fragment');
      assert.equal(fragment.locator.page, null);
    }
    const sections = new Set(value.fragments.map((fragment) => fragment.locator.section));
    assert.equal(sections.has('Abstract'), true);
    assert.ok(sections.size >= 2, `应识别多个章节，实际 ${[...sections].join(',')}`);
    assert.equal(value.provenance.provider, 'local_attachment');
  });

  it('maxPages 原样传给 PDFWorker，并在来源说明中记录', async () => {
    const h = harness({ gateway: { pdfText: { '1/ATT00001': FAKE_PDF_TEXT } } });
    await h.service.extractText({ attachment: { libraryId: 1, itemKey: 'ATT00001' }, maxPages: 3 }, h.ctx);
    const call = h.gateway.calls.find((entry) => entry.method === 'extractPdfText');
    assert.equal(call?.args[1], 3);
  });

  it('片段数超限时返回 partial 并说明截断', async () => {
    const h = harness({
      gateway: { pdfText: { '1/ATT00001': { text: 'word '.repeat(4000), totalPages: 40, extractedPages: 40 } } },
      config: { fragmentSize: 400, maxFragments: 2 },
    });
    const result = await h.service.extractText(
      { attachment: { libraryId: 1, itemKey: 'ATT00001' }, maxPages: null },
      h.ctx,
    );
    assertValid(result);
    assert.equal(result.status, 'partial');
    assert.equal(result.value?.fragments.length, 2);
    assert.match(result.note ?? '', /片段/);
  });

  it('PDFWorker 不可用（文件缺失或加密）时返回 not_found', async () => {
    const h = harness({ gateway: { pdfText: {} } });
    const result = await h.service.extractText(
      { attachment: { libraryId: 1, itemKey: 'ATT00001' }, maxPages: null },
      h.ctx,
    );
    assertValid(result);
    assert.equal(result.status, 'not_found');
    assert.match(result.note ?? '', /文件缺失|密码|文本层/);
  });
});

describe('来源计划与设置', () => {
  it('自定义来源经 HttpClient 取地址再校验下载', async () => {
    const h = harness({
      config: { customSources: [customSource()] },
      httpRoutes: { [CUSTOM_ENDPOINT]: { body: JSON.stringify({ data: { pdfUrl: CUSTOM_PDF_URL } }) } },
      routes: { [CUSTOM_PDF_URL]: { contentType: 'application/pdf', bytes: pdfFixtureBytes() } },
    });
    const result = await h.service.findFulltext(identityWith(), h.ctx);
    assertValid(result);
    assert.equal(result.status, 'success');
    assert.equal(result.value?.provenance.provider, 'custom:c1');
    assert.equal(h.http.calls.length, 1);
    assert.ok(
      h.fetcher.calls.some((call) => call.url === CUSTOM_PDF_URL),
      '应下载自定义来源返回的地址',
    );
  });

  it('自定义来源必须 https，http 地址被跳过且不会发请求', async () => {
    const h = harness({
      config: {
        customSources: [customSource({ urlTemplate: 'http://api.example.test/fulltext?doi={doi}' })],
      },
    });
    const result = await h.service.findFulltext(identityWith(), h.ctx);
    assertValid(result);
    assert.equal(result.status, 'not_found');
    assert.match(result.note ?? '', /https/);
    assert.equal(h.http.calls.length, 0);
  });

  it('缺少占位符的自定义来源被跳过并记录原因', async () => {
    const h = harness({
      config: { customSources: [customSource({ urlTemplate: 'https://api.example.test/x?pmid={pmid}' })] },
    });
    const result = await h.service.findFulltext(identityWith({ doi: null }), h.ctx);
    assertValid(result);
    assert.match(result.note ?? '', /\{pmid\}/);
    assert.equal(h.http.calls.length, 0);
  });

  it('设置关闭全文字段时返回 not_requested', async () => {
    const h = harness({
      settings: [
        {
          moduleId: 'fulltext',
          fields: [createFieldSettings({ field: 'fulltext', enabled: false })],
          updatedAt: FIXTURE_TIME,
        },
      ],
    });
    const result = await h.service.findFulltext(identityWith({ doi: null }), h.ctx);
    assert.equal(result.status, 'not_requested');
  });

  it('设置中的来源顺序决定探测先后', async () => {
    const h = harness({
      config: { customSources: [customSource()] },
      settings: [
        {
          moduleId: 'fulltext',
          fields: [
            createFieldSettings({
              field: 'fulltext',
              providers: [
                createProviderSetting({ id: 'custom:c1', label: '自定义', kind: 'custom', order: 0 }),
                createProviderSetting({ id: 'doi', label: 'DOI', order: 1 }),
              ],
            }),
          ],
          updatedAt: FIXTURE_TIME,
        },
      ],
      httpRoutes: { [CUSTOM_ENDPOINT]: { body: JSON.stringify({ data: { pdfUrl: CUSTOM_PDF_URL } }) } },
      routes: {
        [CUSTOM_PDF_URL]: { contentType: 'application/pdf', bytes: pdfFixtureBytes() },
        [DOI_URL]: { contentType: 'application/pdf', bytes: pdfFixtureBytes() },
      },
    });
    const result = await h.service.findFulltext(identityWith(), h.ctx);
    assertValid(result);
    assert.equal(result.status, 'success');
    assert.equal(h.fetcher.calls.length, 1);
    assert.equal(h.fetcher.calls[0]?.url, CUSTOM_PDF_URL);
  });
});

describe('Zotero 原生解析器路径', () => {
  it('显式允许时才调用 getFileResolvers / addFileFromURLs，并透传方法与选项', async () => {
    const h = harness({
      config: { allowZoteroAttachmentCreation: true },
      gateway: {
        resolvers: [{}],
        createdAttachment: attachmentRecord(1, 'NEWATT01', 'application/pdf', true),
      },
    });
    const result = await h.service.findFulltext(identityWith(), h.ctx);
    assertValid(result);
    assert.equal(result.status, 'success');
    assert.equal(result.value?.source, 'resolver');
    assert.equal(result.value?.attachment?.itemKey, 'NEWATT01');

    const resolverCall = h.gateway.calls.find((call) => call.method === 'getFileResolvers');
    assert.deepEqual(resolverCall?.args[1], ['doi', 'url', 'oa']);
    assert.equal(resolverCall?.args[2], false);
    assert.equal(h.gateway.calls.filter((call) => call.method === 'addFileFromURLs').length, 1);
  });

  it('默认不创建附件：未授权时完全不调用原生下载', async () => {
    const h = harness({
      gateway: { resolvers: [{}], createdAttachment: attachmentRecord(1, 'NEWATT01', 'application/pdf', true) },
    });
    const result = await h.service.findFulltext(identityWith(), h.ctx);
    assertValid(result);
    assert.equal(result.status, 'not_found');
    assert.equal(h.gateway.calls.filter((call) => call.method === 'addFileFromURLs').length, 0);
  });

  it('已找到非 PDF 全文时，获授权仍会尝试原生解析器拿 PDF', async () => {
    const h = harness({
      config: { allowZoteroAttachmentCreation: true },
      routes: {
        [DOI_URL]: { contentType: 'application/epub+zip', bytes: new TextEncoder().encode('PK epub body') },
      },
      gateway: { resolvers: [{}], createdAttachment: attachmentRecord(1, 'NEWATT01', 'application/pdf', true) },
    });
    const result = await h.service.findFulltext(identityWith(), h.ctx);
    assertValid(result);
    assert.equal(result.status, 'success');
    assert.equal(result.value?.source, 'resolver');
    assert.equal(result.value?.file?.isPdf, true);
  });

  it('原生下载只留下附件记录时如实标记 attachmentRecordOnly', async () => {
    const h = harness({
      config: { allowZoteroAttachmentCreation: true },
      gateway: {
        resolvers: [{}],
        createdAttachment: attachmentRecord(1, 'NEWATT01', 'application/pdf', false),
      },
    });
    const result = await h.service.findFulltext(identityWith(), h.ctx);
    assertValid(result);
    assert.equal(result.status, 'partial');
    assert.equal(result.value?.attachmentRecordOnly, true);
    assert.equal(result.value?.file, null);
    assert.match(result.note ?? '', /附件记录/);
  });
});
