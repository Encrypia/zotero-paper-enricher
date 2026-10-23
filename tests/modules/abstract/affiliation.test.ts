import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createWorkAffiliation, dedupeAffiliations } from '../../../src/contracts/affiliation.js';
import { pageLocator } from '../../../src/contracts/evidence.js';
import { createJournalIdentity, createWorkIdentity } from '../../../src/contracts/identity.js';
import {
  createFieldSettings,
  createProviderSetting,
  type CustomHttpSource,
  type FieldId,
  type ModuleSettings,
} from '../../../src/contracts/settings.js';
import {
  createMockJobContext,
  createMockSettingsStore,
  FIXTURE_TIME,
  fixtureEvidence,
  fixtureIdentity,
  fixtureItemRef,
  fixtureProvenance,
} from '../../../src/contracts/mocks/index.js';
import { succeeded } from '../../../src/contracts/results.js';
import {
  createAffiliationService,
  createMemoryAffiliationStore,
  parseAffiliation,
  type AffiliationServiceOptions,
} from '../../../src/modules/abstract/index.js';
import type { LocatedText } from '../../../src/contracts/fulltext.js';
import {
  createFakeHttp,
  FAST_RETRY,
  jsonResponse,
  sequenceHandler,
  urlRouter,
  type FakeHttp,
} from './helpers.js';

const MDPI_DOI = '10.3390/bios12070457';
const IEEE_DOI = '10.1109/memb.2004.1360407';

function settingsStore(ids: string[], enabled = true) {
  const settings: ModuleSettings = {
    moduleId: 'abstract',
    updatedAt: FIXTURE_TIME,
    fields: [
      createFieldSettings({
        field: 'affiliation' as FieldId,
        enabled,
        providers: ids.map((id, index) => createProviderSetting({ id, label: id, order: index })),
      }),
    ],
  };
  return createMockSettingsStore([settings]);
}

function service(http: FakeHttp, patch: Partial<AffiliationServiceOptions> = {}) {
  return createAffiliationService({ http: http.http, retry: FAST_RETRY, ...patch });
}

function pdfFirstPage(text: string) {
  const located: LocatedText = {
    fragments: text ? [{ fragmentId: 'p1', text, locator: pageLocator(1) }] : [],
    characterCount: text.length,
    pageCount: 1,
    ocrRequired: false,
    provenance: fixtureProvenance({ provider: 'mock_pdf' }),
  };
  return { readFirstPages: async () => succeeded(located, fixtureProvenance({ provider: 'mock_pdf' })) };
}

const MDPI_OPENALEX = {
  doi: `https://doi.org/${MDPI_DOI}`,
  authorships: [
    {
      is_corresponding: true,
      institutions: [
        { display_name: 'University of Tunis El Manar', country_code: 'TN', ror: 'https://ror.org/04c0x3v75' },
      ],
      raw_affiliation_strings: ['Department of Chemistry, University of Tunis El Manar, Tunis, Tunisia'],
    },
    {
      institutions: [
        { display_name: 'Université de Lorraine', country_code: 'FR', ror: 'https://ror.org/04v2w6d45' },
      ],
      raw_affiliation_strings: ['Université de Lorraine, CNRS, LCPME, F-54000 Nancy, France'],
    },
    {
      institutions: [{ display_name: 'University of Hong Kong', country_code: 'HK' }],
      raw_affiliation_strings: ['Department of Chemistry, University of Hong Kong, Hong Kong, China'],
    },
  ],
};

const MDPI_CROSSREF = {
  message: {
    DOI: MDPI_DOI,
    author: [
      {
        affiliation: [
          { name: 'Department of Chemistry, University of Tunis El Manar, Tunis 2092, Tunisia' },
          { name: 'Université de Lorraine, CNRS, LCPME, F-54000 Nancy, France' },
        ],
      },
      {
        affiliation: [
          {
            name: 'State Key Laboratory of Chemical Resource Engineering, Beijing University of Chemical Technology, Beijing 100029, China',
          },
          { name: 'Department of Chemistry, The University of Hong Kong, Hong Kong, China' },
        ],
      },
    ],
  },
};

describe('机构解析', () => {
  it('从地址串取机构段并配对国家', () => {
    const parsed = parseAffiliation(
      'Department of Chemistry, The University of Hong Kong, Pokfulam, Hong Kong, China',
    );
    assert.ok(parsed);
    assert.equal(parsed?.institutionName, 'University of Hong Kong');
    assert.equal(parsed?.countryCode, 'HK');
    assert.match(parsed?.countryName ?? '', /Hong Kong/);
  });

  it('没有国家时保持 null，不猜测', () => {
    const parsed = parseAffiliation('Some Institute of Advanced Study');
    assert.ok(parsed);
    assert.equal(parsed?.countryCode, null);
    assert.equal(parsed?.countryName, null);
  });
});

describe('机构抓取：多来源合并', () => {
  it('OpenAlex + Crossref 的机构全部列出并按机构名+国家去重', async () => {
    const fake = createFakeHttp(
      urlRouter([
        { match: 'api.openalex.org', response: jsonResponse(MDPI_OPENALEX, '') },
        { match: 'api.crossref.org', response: jsonResponse(MDPI_CROSSREF, '') },
      ]),
    );
    const affiliationService = service(fake, { settings: settingsStore(['openalex', 'crossref']) });
    const result = await affiliationService.findAffiliation(
      fixtureIdentity({ doi: MDPI_DOI }),
      createMockJobContext({ jobId: 'aff-merge' }),
    );

    assert.equal(result.status, 'success');
    assert.ok(result.value);
    const names = result.value.institutions.map((record) => record.institutionName);
    assert.deepEqual(names, [
      'University of Tunis El Manar',
      'Université de Lorraine',
      'University of Hong Kong',
      'State Key Laboratory of Chemical Resource Engineering',
    ]);
    const keys = result.value.institutions.map((record) => `${record.institutionName}|${record.countryCode}`);
    assert.equal(new Set(keys).size, keys.length);
    assert.deepEqual(result.value.countries, ['TN', 'FR', 'HK', 'CN']);
    assert.equal(result.value.manualEdited, false);
    assert.equal(result.value.institutions[0]?.rorId, 'https://ror.org/04c0x3v75');
    assert.equal(result.value.institutions[1]?.countryName, 'France');
    assert.deepEqual(
      result.attempts.map((attempt) => [attempt.provider, attempt.status]),
      [
        ['openalex', 'success'],
        ['crossref', 'success'],
      ],
    );
  });

  it('部分来源缺失时仍返回已取得的机构（IEEE：Crossref 无机构，仅 OpenAlex 第一作者有 US）', async () => {
    const openAlex = {
      doi: `https://doi.org/${IEEE_DOI}`,
      authorships: [
        {
          institutions: [
            { display_name: 'Oak Ridge National Laboratory', country_code: 'US', ror: 'https://ror.org/01qz5mb56' },
          ],
          raw_affiliation_strings: ['Oak Ridge National Laboratory, Oak Ridge, TN 37831, USA'],
        },
        { institutions: [], raw_affiliation_strings: [] },
      ],
    };
    const crossref = {
      message: {
        DOI: IEEE_DOI,
        author: [{ affiliation: [] }, { affiliation: [] }],
      },
    };
    const fake = createFakeHttp(
      urlRouter([
        { match: 'api.openalex.org', response: jsonResponse(openAlex, '') },
        { match: 'api.crossref.org', response: jsonResponse(crossref, '') },
      ]),
    );
    const affiliationService = service(fake, { settings: settingsStore(['openalex', 'crossref']) });
    const result = await affiliationService.findAffiliation(fixtureIdentity({ doi: IEEE_DOI }), createMockJobContext());

    assert.equal(result.status, 'success');
    assert.equal(result.value?.institutions.length, 1);
    assert.equal(result.value?.institutions[0]?.institutionName, 'Oak Ridge National Laboratory');
    assert.deepEqual(result.value?.countries, ['US']);
    assert.deepEqual(
      result.attempts.map((attempt) => [attempt.provider, attempt.status]),
      [
        ['openalex', 'success'],
        ['crossref', 'not_found'],
      ],
    );
  });

  it('一个来源失败但另一个有数据时返回 partial 并说明覆盖不全', async () => {
    const fake = createFakeHttp(
      urlRouter([
        { match: 'api.openalex.org', response: jsonResponse(MDPI_OPENALEX, '') },
        { match: 'esearch.fcgi', response: { status: 500, url: '', headers: {}, body: 'boom' } },
      ]),
    );
    const affiliationService = service(fake, { settings: settingsStore(['openalex', 'pubmed']) });
    const result = await affiliationService.findAffiliation(
      fixtureIdentity({ doi: MDPI_DOI, pmid: '12345678' }),
      createMockJobContext({ jobId: 'aff-partial' }),
    );

    assert.equal(result.status, 'partial');
    assert.match(result.note ?? '', /部分来源失败/);
    assert.equal(result.value?.institutions.length, 3);
    assert.equal(result.attempts.find((attempt) => attempt.provider === 'pubmed')?.status, 'failed');
  });

  it('全部来源无机构时返回 not_found', async () => {
    const fake = createFakeHttp(() => jsonResponse({ doi: `https://doi.org/${IEEE_DOI}`, authorships: [] }, ''));
    const affiliationService = service(fake, { settings: settingsStore(['openalex']) });
    const result = await affiliationService.findAffiliation(fixtureIdentity({ doi: IEEE_DOI }), createMockJobContext());
    assert.equal(result.status, 'not_found');
    assert.match(result.note ?? '', /未找到机构信息/);
  });
});

describe('机构抓取：PDF 首页', () => {
  it('列出首页多个机构并与国家成对', async () => {
    const firstPage = [
      'Zinc-air battery catalysts for grid storage',
      'A. Author, B. Author',
      'Oak Ridge National Laboratory, Oak Ridge, TN 37831, USA',
      'Department of Physics, Tsinghua University, Beijing 100084, China',
      'Abstract',
      'Rechargeable zinc-air batteries need bifunctional catalysts.',
    ].join('\n');
    const fake = createFakeHttp(() => jsonResponse({}, ''));
    const affiliationService = service(fake, {
      settings: settingsStore(['local_pdf']),
      pdfText: pdfFirstPage(firstPage),
    });
    const result = await affiliationService.findAffiliation(fixtureIdentity({ doi: MDPI_DOI }), createMockJobContext());

    assert.equal(result.status, 'success');
    assert.deepEqual(result.value?.institutions.map((record) => record.institutionName), [
      'Oak Ridge National Laboratory',
      'Tsinghua University',
    ]);
    assert.deepEqual(result.value?.countries, ['US', 'CN']);
    assert.ok(result.value?.evidence.length);
  });
});

describe('机构抓取：手动编辑优先', () => {
  const item = fixtureItemRef({ itemKey: 'MANUAL01' });

  it('保存手动机构后重新抓取不得静默覆盖', async () => {
    const fake = createFakeHttp(() => jsonResponse(MDPI_OPENALEX, ''));
    const store = createMemoryAffiliationStore();
    const affiliationService = service(fake, { settings: settingsStore(['openalex']), store });
    const ctx = createMockJobContext({ jobId: 'manual' });

    const saved = await affiliationService.saveManualAffiliation(
      item,
      createWorkAffiliation({
        institutions: [
          {
            institutionName: '  Tsinghua University ',
            rorId: null,
            countryCode: 'CN',
            countryName: 'China',
            rawText: 'Tsinghua University, Beijing, China',
            isCorresponding: null,
            provenance: fixtureProvenance({ provider: 'manual' }),
          },
        ],
        countries: ['CN'],
        evidence: [fixtureEvidence()],
      }),
      ctx,
    );
    assert.equal(saved.status, 'success');
    assert.equal(saved.value?.manualEdited, true);
    assert.equal(saved.value?.institutions[0]?.institutionName, 'Tsinghua University');
    assert.deepEqual(saved.value?.countries, ['CN']);

    const identity = fixtureIdentity({ doi: MDPI_DOI, item });
    const refetched = await affiliationService.findAffiliation(identity, ctx);
    assert.equal(refetched.status, 'success');
    assert.equal(refetched.value?.manualEdited, true);
    assert.equal(refetched.value?.institutions.length, 1);
    assert.equal(fake.requests.length, 0, 'manualEdited 时不应发起抓取');

    const forced = await affiliationService.findAffiliation(identity, ctx, { ignoreManual: true });
    assert.equal(forced.status, 'success');
    assert.equal(forced.value?.manualEdited, false);
    assert.ok(fake.requests.length > 0, '显式重抓时才请求来源');
  });

  it('空机构列表拒绝保存', async () => {
    const fake = createFakeHttp(() => jsonResponse({}, ''));
    const affiliationService = service(fake, { store: createMemoryAffiliationStore() });
    const result = await affiliationService.saveManualAffiliation(
      item,
      createWorkAffiliation({ institutions: [] }),
      createMockJobContext(),
    );
    assert.equal(result.status, 'failed');
    assert.match(result.error?.message ?? '', /机构列表为空/);
  });
});

describe('机构去重', () => {
  it('同名不同国家的机构各自保留', () => {
    const base = {
      rorId: null,
      countryName: null,
      rawText: null,
      isCorresponding: null,
      provenance: fixtureProvenance(),
    };
    const deduped = dedupeAffiliations([
      { ...base, institutionName: 'Example University', countryCode: 'US' },
      { ...base, institutionName: 'Example University', countryCode: 'GB' },
      { ...base, institutionName: 'example university', countryCode: 'US' },
    ]);
    assert.equal(deduped.length, 2);
  });

  it('无国家时仍保留机构，但不产生国家项', async () => {
    const crossref = {
      message: {
        DOI: MDPI_DOI,
        author: [{ affiliation: [{ name: 'Some Institute of Advanced Study' }] }],
      },
    };
    const fake = createFakeHttp(
      sequenceHandler([jsonResponse(crossref, ''), jsonResponse(crossref, '')]),
    );
    const affiliationService = service(fake, { settings: settingsStore(['crossref']) });
    const result = await affiliationService.findAffiliation(fixtureIdentity({ doi: MDPI_DOI }), createMockJobContext());
    assert.equal(result.status, 'success');
    assert.equal(result.value?.institutions[0]?.countryCode, null);
    assert.deepEqual(result.value?.countries, []);
  });
});

describe('机构抓取：身份与开关', () => {  it('没有机构来源配置时按默认顺序（OpenAlex 优先）', async () => {
    const fake = createFakeHttp(
      urlRouter([
        { match: 'api.openalex.org', response: jsonResponse(MDPI_OPENALEX, '') },
        { match: 'esearch.fcgi', response: jsonResponse({ esearchresult: { idlist: [] } }, '') },
        { match: 'api.crossref.org', response: jsonResponse({ message: { DOI: MDPI_DOI, author: [{ affiliation: [] }] } }, '') },
      ]),
    );
    const affiliationService = service(fake);
    const identity = createWorkIdentity({
      doi: MDPI_DOI,
      journal: createJournalIdentity(),
      matchedBy: ['doi'],
      matchConfidence: 1,
    });
    const result = await affiliationService.findAffiliation(identity, createMockJobContext());
    assert.equal(result.status, 'success');
    assert.equal(result.attempts[0]?.provider, 'openalex');
  });

  it('没有 DOI 且没有库内条目时不发请求', async () => {
    const fake = createFakeHttp(() => jsonResponse({}, ''));
    const affiliationService = service(fake);
    const identity = createWorkIdentity({ title: '只有题名', matchedBy: ['title_author_year'], matchConfidence: 0.5 });
    const result = await affiliationService.findAffiliation(identity, createMockJobContext());
    assert.equal(result.status, 'not_requested');
    assert.equal(fake.requests.length, 0);
    assert.ok(result.attempts.every((attempt) => attempt.status === 'not_requested'));
  });
});

const customAffiliationSource: CustomHttpSource = {
  id: 'custom-aff',
  label: '自建机构接口',
  moduleId: 'abstract',
  field: 'affiliation',
  urlTemplate: 'https://api.example.org/affiliations?doi={doi}',
  method: 'GET',
  headers: { 'X-Api-Key': '$credential' },
  credentialRef: 'aff-key',
  responsePath: 'data.affiliations',
  timeoutMs: 5000,
  enabled: true,
  order: 0,
};

describe('机构抓取：自定义来源', () => {
  it('按模板取数组响应、带上凭据并解析机构与国家', async () => {
    const fake = createFakeHttp((url, options) => {
      assert.equal(options?.headers?.['X-Api-Key'], 'secret-affiliation-key');
      return jsonResponse(
        {
          data: {
            affiliations: [
              'Department of Physics, Tsinghua University, Beijing, China',
              'Oak Ridge National Laboratory, Oak Ridge, TN, USA',
            ],
          },
        },
        url,
      );
    });
    const affiliationService = service(fake, {
      settings: settingsStore(['custom-aff']),
      customSources: { list: () => [customAffiliationSource] },
      resolveCredential: async (ref) => (ref === 'aff-key' ? 'secret-affiliation-key' : null),
    });
    const result = await affiliationService.findAffiliation(fixtureIdentity({ doi: MDPI_DOI }), createMockJobContext());

    assert.equal(result.status, 'success');
    assert.deepEqual(
      result.value?.institutions.map((record) => record.institutionName),
      ['Tsinghua University', 'Oak Ridge National Laboratory'],
    );
    assert.deepEqual(result.value?.countries, ['CN', 'US']);
    assert.equal(result.value?.institutions[0]?.provenance.method, 'custom-http');
    assert.match(fake.requests[0]?.url ?? '', /^https:\/\/api\.example\.org\/affiliations\?doi=/);
  });

  it('自定义机构来源仅允许 https', async () => {
    const fake = createFakeHttp(() => jsonResponse({}, ''));
    const affiliationService = service(fake, {
      settings: settingsStore(['custom-aff']),
      customSources: { list: () => [{ ...customAffiliationSource, urlTemplate: 'http://api.example.org/{doi}' }] },
    });
    const result = await affiliationService.findAffiliation(fixtureIdentity({ doi: MDPI_DOI }), createMockJobContext());
    assert.equal(result.status, 'failed');
    assert.match(result.error?.message ?? '', /https/);
    assert.equal(fake.requests.length, 0);
  });

  it('自定义配置缺失时不静默忽略，记录失败尝试', async () => {
    const fake = createFakeHttp(() => jsonResponse({}, ''));
    const affiliationService = service(fake, { settings: settingsStore(['custom-aff']) });
    const result = await affiliationService.findAffiliation(fixtureIdentity({ doi: MDPI_DOI }), createMockJobContext());
    assert.equal(result.status, 'failed');
    assert.equal(result.attempts[0]?.provider, 'custom-aff');
    assert.match(result.attempts[0]?.error?.message ?? '', /不支持该来源/);
  });
});
