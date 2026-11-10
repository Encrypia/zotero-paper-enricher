import assert from 'node:assert/strict';
import test from 'node:test';
import { createKeywordFetcher, parseEuropePmcKeywords, parseOpenAlexKeywords } from '../../src/modules/abstract/keywords.js';
import { createMockJobContext, createMockServices } from '../../src/contracts/mocks/index.js';
import { fixtureItemRef, fixtureProvenance } from '../../src/contracts/mocks/fixtures.js';
import { createWorkIdentity } from '../../src/contracts/identity.js';
import { createFieldSelection, emptyStoredFacts, type ScannedItem } from '../../src/ui/types.js';
import { planWrites } from '../../src/ui/write-plan.js';
import { keywordTagsOf } from '../../src/contracts/abstract.js';
import type { HttpClient, HttpResponse } from '../../src/contracts/http.js';

const json = (body: unknown): HttpResponse => ({ status: 200, headers: {}, body: JSON.stringify(body), url: 'https://example.test' });
/** 最小 HttpClient：关键词拓取只用 request / getJson。 */
const httpOf = (handler: (url: string) => HttpResponse): HttpClient => ({
  request: async (url: string) => handler(url),
  getJson: async (url: string) => ({ data: JSON.parse(handler(url).body), response: handler(url) }),
});

function identity() {
  const item = fixtureItemRef({ itemKey: 'KW01' });
  return createWorkIdentity({
    item, doi: '10.1103/PhysRevLett.116.061102', title: '关键词测试', authors: ['张三'], year: 2016,
    matchedBy: ['zotero_item', 'doi'], matchConfidence: 1,
    journal: { issn: null, issnL: null, title: null, aliases: [] },
  });
}

test('解析 OpenAlex keywords 与 Europe PMC 关键词/MeSH，去重并限制数量', () => {
  assert.deepEqual(
    parseOpenAlexKeywords({ keywords: [{ display_name: 'gravitational waves' }, { display_name: 'Gravitational Waves' }, { display_name: 'LIGO' }] }),
    ['gravitational waves', 'LIGO'],
  );
  assert.deepEqual(parseOpenAlexKeywords({}), []);
  assert.deepEqual(
    parseEuropePmcKeywords({
      keywordList: { keyword: ['Raman spectroscopy', 'SERS'] },
      meshHeadingList: { meshHeading: [{ descriptorName: 'Humans' }, { descriptorName: 'Gold' }] },
    }),
    { keywords: ['Raman spectroscopy', 'SERS'], meshTerms: ['Humans', 'Gold'] },
  );
});

test('关键词抓取：两个来源合并去重，只有 MeSH 时记为未找到作者关键词', async () => {
  const calls: string[] = [];
  const http = httpOf((url) => {
    calls.push(url);
    if (url.includes('openalex')) return json({ keywords: [{ display_name: 'LIGO' }, { display_name: 'black holes' }] });
    return json({ resultList: { result: [{ keywordList: { keyword: ['LIGO', 'binary black hole'] } }] } });
  });
  const result = await createKeywordFetcher({ http, now: () => '2026-11-11T00:00:00.000Z' }).findKeywords(identity(), createMockJobContext());
  assert.equal(result.status, 'success');
  assert.deepEqual(result.value?.keywords, ['LIGO', 'black holes', 'binary black hole']);
  assert.equal(calls.length, 2, '只查 OpenAlex 与 Europe PMC');
  assert.match(calls[0]!, /api\.openalex\.org/);

  const meshOnly = await createKeywordFetcher({
    http: httpOf(() => json({ resultList: { result: [{ meshHeadingList: { meshHeading: [{ descriptorName: 'Humans' }] } }] } })),
  }).findKeywords(identity(), createMockJobContext());
  assert.equal(meshOnly.status, 'not_found');
  assert.match(meshOnly.note ?? '', /MeSH/);
});

test('没有 DOI 时不发起关键词请求', async () => {
  let called = 0;
  const result = await createKeywordFetcher({ http: httpOf(() => { called += 1; return json({}); }) })
    .findKeywords(createWorkIdentity({ item: null, doi: null, title: '无 DOI', authors: [], year: null, matchedBy: ['zotero_item'], matchConfidence: 0, journal: { issn: null, issnL: null, title: null, aliases: [] } }), createMockJobContext());
  assert.equal(result.status, 'not_found');
  assert.equal(called, 0);
});

test('写入计划：关键词列只在有空缺时规划标签写入', () => {
  const services = createMockServices().services;
  const base: ScannedItem = {
    item: fixtureItemRef({ itemKey: 'KW02' }),
    label: '文献',
    year: 2016,
    journalTitle: null,
    journalName: null,
    identity: { status: 'success', value: identity(), error: null, note: null },
    existingAbstract: '已有摘要',
    existingKeywords: [],
    keywords: {
      status: 'success',
      value: { keywords: ['LIGO', 'black holes'], meshTerms: [], provenance: fixtureProvenance(), attempts: [] },
      error: null,
      note: null,
    },
    abstract: { status: 'not_requested', value: null, error: null, note: null },
    fulltext: { status: 'not_requested', value: null, error: null, note: null },
    citations: { status: 'not_requested', value: null, error: null, note: null },
    metrics: { status: 'not_requested', value: null, error: null, note: null },
    stored: emptyStoredFacts(),
    localFulltext: false,
    localFulltextPages: null,
    metricsFromCache: false,
  };
  const fields = createFieldSelection({ abstract: false, fulltext: false, citations: false, metrics: false, affiliation: false });
  const plan = planWrites([base], { fields });
  assert.deepEqual(plan.writes.map(write => write.kind), ['keywords']);
  assert.match(plan.writes[0]!.summary, /2 个作者关键词/);

  const filled = planWrites([{ ...base, existingKeywords: ['LIGO'] }], { fields });
  assert.deepEqual(filled.writes, []);
  assert.match(filled.skipped[0]!.reason, /已有作者关键词/);
  // 服务只用于类型完整性，未参与断言。
  assert.ok(services);
});

test('已有 `pe/kw:` 标签能被识别，用户自己的标签不算关键词', () => {
  assert.deepEqual(keywordTagsOf([{ tag: 'pe/kw:LIGO' }, { tag: 'kw:black holes' }, { tag: 'SERS' }, { tag: 'pe/ai-note' }]), ['LIGO', 'black holes']);
});
