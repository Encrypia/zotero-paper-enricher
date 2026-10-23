import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createFieldSettings, createProviderSetting, type CustomHttpSource, type FieldId, type ModuleSettings } from '../../../src/contracts/settings.js';
import { createMockJobContext, createMockSettingsStore, FIXTURE_TIME, fixtureIdentity, fixtureProvenance } from '../../../src/contracts/mocks/index.js';
import { createWorkIdentity, createJournalIdentity } from '../../../src/contracts/identity.js';
import { pageLocator } from '../../../src/contracts/evidence.js';
import { succeeded } from '../../../src/contracts/results.js';
import {
  createAbstractService,
  PDF_BOUNDARY_AMBIGUOUS_NOTE,
  type AbstractServiceOptions,
} from '../../../src/modules/abstract/index.js';
import type { LocatedText, LocatedTextResult } from '../../../src/contracts/fulltext.js';
import {
  createFakeHttp,
  FAST_RETRY,
  jsonResponse,
  LONG_ABSTRACT,
  invertedIndex,
  sequenceHandler,
  SHORT_ABSTRACT,
  type FakeHttp,
} from './helpers.js';

function settingsStore(field: FieldId, ids: string[], enabled = true) {
  const settings: ModuleSettings = {
    moduleId: 'abstract',
    updatedAt: FIXTURE_TIME,
    fields: [
      createFieldSettings({
        field,
        enabled,
        providers: ids.map((id, index) => createProviderSetting({ id, label: id, order: index })),
      }),
    ],
  };
  return createMockSettingsStore([settings]);
}

function pdfSource(pointer: () => Promise<LocatedTextResult>) {
  return { readFirstPages: async () => pointer() };
}

function locatedText(text: string, ocrRequired = false): LocatedText {
  return {
    fragments: text
      ? [{ fragmentId: 'page-1', text, locator: pageLocator(1) }]
      : [],
    characterCount: text.length,
    pageCount: 3,
    ocrRequired,
    provenance: fixtureProvenance({ provider: 'mock_pdf' }),
  };
}

function service(http: FakeHttp, patch: Partial<AbstractServiceOptions> = {}) {
  return createAbstractService({
    http: http.http,
    retry: FAST_RETRY,
    ...patch,
  });
}

const MDPI_DOI = '10.3390/bios12070457';

describe('摘要服务：身份与写入边界', () => {
  it('无 DOI 时不按题名首条结果直接写入，而是标记人工复核', async () => {
    const custom: CustomHttpSource = {
      id: 'custom-title',
      label: '题名检索',
      moduleId: 'abstract',
      field: 'abstract',
      urlTemplate: 'https://example.org/search?title={title}',
      method: 'GET',
      headers: {},
      credentialRef: null,
      responsePath: 'data.abstract',
      timeoutMs: 5000,
      enabled: true,
      order: 1,
    };
    const fake = createFakeHttp(() => jsonResponse({ data: { abstract: LONG_ABSTRACT } }, ''));
    const identity = createWorkIdentity({
      item: { libraryId: 1, itemKey: 'NO_DOI001' },
      journal: createJournalIdentity(),
      title: 'Zinc air battery catalysts',
      matchedBy: ['zotero_item', 'title_author_year'],
      matchConfidence: 0.5,
    });
    const abstractService = service(fake, {
      settings: settingsStore('abstract', ['crossref', 'custom-title']),
      customSources: { list: () => [custom] },
    });
    const result = await abstractService.findAbstract(identity, createMockJobContext({ jobId: 'no-doi' }));

    assert.equal(result.status, 'success');
    assert.ok(result.value);
    assert.equal(result.value.needsReview, true);
    assert.match(result.value.reviewReason ?? '', /题名|强标识符/);
    assert.ok(result.value.identity.matchConfidence <= 0.5);
    assert.deepEqual(
      result.attempts.map((attempt) => [attempt.provider, attempt.status]),
      [
        ['crossref', 'not_requested'],
        ['custom-title', 'success'],
      ],
    );
    assert.equal(fake.requests.length, 1);
    assert.match(fake.requests[0]?.url ?? '', /^https:\/\/example\.org\/search\?title=/);
  });

  it('已有摘要不覆盖：一次请求都不发', async () => {
    const fake = createFakeHttp(() => jsonResponse({ message: { DOI: MDPI_DOI, abstract: LONG_ABSTRACT } }, ''));
    const abstractService = service(fake, { settings: settingsStore('abstract', ['crossref']) });
    const result = await abstractService.findAbstract(fixtureIdentity({ doi: MDPI_DOI }), createMockJobContext(), {
      currentAbstract: '用户已经写好的摘要内容',
    });
    assert.equal(result.status, 'not_found');
    assert.match(result.note ?? '', /已保留/);
    assert.equal(result.value, null);
    assert.equal(fake.requests.length, 0);
  });

  it('通过 storage 读取已有摘要时同样跳过抓取', async () => {
    const fake = createFakeHttp(() => jsonResponse({}, ''));
    const abstractService = service(fake, {
      settings: settingsStore('abstract', ['crossref']),
      storage: {
        readAbstract: async () =>
          succeeded(
            { text: 'storage 中已有的摘要', provenance: fixtureProvenance(), schemaVersion: '1.1.0' },
            fixtureProvenance(),
          ),
      },
    });
    const result = await abstractService.findAbstract(fixtureIdentity({ doi: MDPI_DOI }), createMockJobContext());
    assert.equal(result.status, 'not_found');
    assert.match(result.note ?? '', /已保留/);
    assert.equal(fake.requests.length, 0);
  });

  it('所有来源停用时返回 not_requested', async () => {
    const fake = createFakeHttp(() => jsonResponse({}, ''));
    const abstractService = service(fake, { settings: settingsStore('abstract', ['crossref'], false) });
    const result = await abstractService.findAbstract(fixtureIdentity({ doi: MDPI_DOI }), createMockJobContext());
    assert.equal(result.status, 'not_requested');
    assert.equal(fake.requests.length, 0);
  });
});

describe('摘要服务：PDF 与边界', () => {
  it('PDF 结束边界不明确时返回待核查，不截取正文', async () => {
    const page = [
      'Abstract',
      'This passage starts like an abstract but the page never marks the end, so the text must not be guessed.',
      'Body text continues here and would be wrong to store as an abstract.',
    ].join('\n');
    const fake = createFakeHttp(() => jsonResponse({}, ''));
    const abstractService = service(fake, {
      settings: settingsStore('abstract', ['local_pdf']),
      pdfText: pdfSource(async () => succeeded(locatedText(page), fixtureProvenance())),
    });
    const result = await abstractService.findAbstract(fixtureIdentity({ doi: MDPI_DOI }), createMockJobContext());
    assert.equal(result.status, 'not_found');
    assert.equal(result.value, null);
    assert.match(result.note ?? '', /需人工核查/);
    assert.ok((result.note ?? '').includes(PDF_BOUNDARY_AMBIGUOUS_NOTE));
  });

  it('扫描件/无文本层返回 not_found 并说明首版不支持 OCR', async () => {
    const fake = createFakeHttp(() => jsonResponse({}, ''));
    const abstractService = service(fake, {
      settings: settingsStore('abstract', ['local_pdf']),
      pdfText: pdfSource(async () => succeeded(locatedText('', true), fixtureProvenance())),
    });
    const result = await abstractService.findAbstract(fixtureIdentity({ doi: MDPI_DOI }), createMockJobContext());
    assert.equal(result.status, 'not_found');
    assert.match(result.note ?? '', /OCR/);
    assert.match(result.note ?? '', /首版不支持/);
  });

  it('PDF 边界明确时返回带片段定位的证据', async () => {
    const page = [
      'Abstract',
      LONG_ABSTRACT,
      'Keywords: zinc-air; catalyst',
      '1. Introduction',
      'Body text.',
    ].join('\n');
    const fake = createFakeHttp(() => jsonResponse({}, ''));
    const abstractService = service(fake, {
      settings: settingsStore('abstract', ['local_pdf']),
      pdfText: pdfSource(async () => succeeded(locatedText(page), fixtureProvenance())),
    });
    const result = await abstractService.findAbstract(fixtureIdentity({ doi: MDPI_DOI }), createMockJobContext());
    assert.equal(result.status, 'success');
    assert.ok(result.value);
    assert.equal(result.value.provenance.provider, 'local_pdf');
    assert.equal(result.value.evidence[0]?.source, 'fulltext');
    assert.equal(result.value.evidence[0]?.locator.kind, 'page');
  });
});

describe('摘要服务：来源顺序与错误分类', () => {
  it('按设置顺序尝试来源', async () => {
    const fake = createFakeHttp((url) =>
      url.includes('openalex')
        ? jsonResponse({ doi: `https://doi.org/${MDPI_DOI}`, abstract_inverted_index: invertedIndex() }, url)
        : jsonResponse({ message: { DOI: MDPI_DOI, abstract: 'Crossref 摘要不应该被用到，因为 OpenAlex 更靠前。' } }, url),
    );
    const abstractService = service(fake, { settings: settingsStore('abstract', ['openalex', 'crossref']) });
    const result = await abstractService.findAbstract(fixtureIdentity({ doi: MDPI_DOI }), createMockJobContext());
    assert.equal(result.status, 'success');
    assert.equal(result.attempts[0]?.provider, 'openalex');
    assert.equal(result.attempts.length, 1);
    assert.equal(fake.requests.length, 1);
  });

  it('429 跳过该来源：同一任务内不再请求，换任务后重试', async () => {
    const fake = createFakeHttp(() => ({ status: 429, url: '', headers: {}, body: 'slow down' }));
    const abstractService = service(fake, { settings: settingsStore('abstract', ['crossref']) });
    const ctx = createMockJobContext({ jobId: 'job-429' });

    const first = await abstractService.findAbstract(fixtureIdentity({ doi: MDPI_DOI }), ctx);
    assert.equal(first.status, 'failed');
    assert.equal(first.error?.code, 'rate_limited');
    assert.equal(fake.requests.length, 1);

    const second = await abstractService.findAbstract(fixtureIdentity({ doi: MDPI_DOI, item: { libraryId: 1, itemKey: 'B' } }), ctx);
    assert.equal(second.status, 'not_requested');
    assert.match(second.attempts[0]?.error?.message ?? '', /429|限流/);
    assert.equal(fake.requests.length, 1);

    const otherJob = createMockJobContext({ jobId: 'job-429-next' });
    await abstractService.findAbstract(fixtureIdentity({ doi: MDPI_DOI }), otherJob);
    assert.equal(fake.requests.length, 2);
  });

  it('超时重试一次后成功', async () => {
    const fake = createFakeHttp(
      sequenceHandler([
        new Error('Request timed out'),
        jsonResponse({ message: { DOI: MDPI_DOI, abstract: LONG_ABSTRACT } }, ''),
      ]),
    );
    const abstractService = service(fake, { settings: settingsStore('abstract', ['crossref']) });
    const result = await abstractService.findAbstract(fixtureIdentity({ doi: MDPI_DOI }), createMockJobContext());
    assert.equal(result.status, 'success');
    assert.equal(fake.requests.length, 2);
    assert.equal(result.attempts[0]?.status, 'success');
  });

  it('403 不重试，并且本批次后续条目跳过该来源', async () => {
    const fake = createFakeHttp(() => ({ status: 403, url: '', headers: {}, body: 'forbidden' }));
    const abstractService = service(fake, { settings: settingsStore('abstract', ['crossref']) });
    const ctx = createMockJobContext({ jobId: 'job-403' });
    const first = await abstractService.findAbstract(fixtureIdentity({ doi: MDPI_DOI }), ctx);
    assert.equal(first.status, 'failed');
    assert.equal(first.error?.code, 'access_denied');
    assert.equal(fake.requests.length, 1);

    await abstractService.findAbstract(fixtureIdentity({ doi: MDPI_DOI }), ctx);
    assert.equal(fake.requests.length, 1);
  });

  it('Crossref 的 JATS 摘要清洗为纯文本并保留段落', async () => {
    const jats = `<jats:p>${LONG_ABSTRACT}</jats:p><jats:p>Second paragraph with &amp; escaped entity.</jats:p>`;
    const fake = createFakeHttp(() => jsonResponse({ message: { DOI: MDPI_DOI, abstract: jats } }, ''));
    const abstractService = service(fake, { settings: settingsStore('abstract', ['crossref']) });
    const result = await abstractService.findAbstract(fixtureIdentity({ doi: MDPI_DOI }), createMockJobContext());
    assert.equal(result.status, 'success');
    assert.ok(result.value);
    assert.ok(!result.value.text.includes('<jats:p>'));
    assert.ok(result.value.text.includes('\n\nSecond paragraph with & escaped entity.'));
  });

  it('摘要过短时继续尝试下一个来源', async () => {
    const fake = createFakeHttp((url) =>
      url.includes('crossref')
        ? jsonResponse({ message: { DOI: MDPI_DOI, abstract: SHORT_ABSTRACT } }, url)
        : jsonResponse({ doi: `https://doi.org/${MDPI_DOI}`, abstract_inverted_index: invertedIndex() }, url),
    );
    const abstractService = service(fake, { settings: settingsStore('abstract', ['crossref', 'openalex']) });
    const result = await abstractService.findAbstract(fixtureIdentity({ doi: MDPI_DOI }), createMockJobContext());
    assert.equal(result.status, 'success');
    assert.equal(result.value?.provenance.provider, 'openalex');
    assert.deepEqual(
      result.attempts.map((attempt) => attempt.provider),
      ['crossref', 'openalex'],
    );
  });

  it('取消后返回 cancelled', async () => {
    const fake = createFakeHttp(() => jsonResponse({}, ''));
    const abstractService = service(fake, { settings: settingsStore('abstract', ['crossref']) });
    const ctx = createMockJobContext();
    ctx.cancel();
    const result = await abstractService.findAbstract(fixtureIdentity({ doi: MDPI_DOI }), ctx);
    assert.equal(result.status, 'cancelled');
    assert.equal(fake.requests.length, 0);
  });
});
