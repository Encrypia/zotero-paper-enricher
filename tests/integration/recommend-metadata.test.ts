import assert from 'node:assert/strict';
import test from 'node:test';
import { createWorkMetadataFetcher, mergeMetadata, parseCrossrefMetadata, parseOpenAlexMetadata, workNeedsMetadata } from '../../src/modules/recommendations/metadata.js';
import { createWorkIdentity } from '../../src/contracts/identity.js';
import { createMockJobContext } from '../../src/contracts/mocks/index.js';
import type { HttpClient, HttpResponse } from '../../src/contracts/http.js';

const json = (body: unknown): HttpResponse => ({ status: 200, headers: {}, body: JSON.stringify(body), url: 'https://example.test' });
const httpOf = (handler: (url: string) => HttpResponse): HttpClient => ({
  request: async (url: string) => handler(url),
  getJson: async (url: string) => ({ data: JSON.parse(handler(url).body), response: handler(url) }),
});
/** 只有 DOI、没有题名的候选：这正是引文来源返回一跳邻居时的样子。 */
const doiOnly = (doi = '10.1126/sciadv.aav5335') => createWorkIdentity({
  doi, title: null, authors: [], year: null, matchedBy: ['doi'], matchConfidence: 1,
  journal: { issn: null, issnL: null, title: null, aliases: [] },
});

test('缺题名/年份/期刊的候选需要回填；齐全的不再请求', () => {
  assert.equal(workNeedsMetadata(doiOnly()), true);
  const complete = createWorkIdentity({ doi: '10.1000/x', title: '完整题名', authors: ['A'], year: 2020, matchedBy: ['doi'], matchConfidence: 1, journal: { issn: null, issnL: null, title: '期刊', aliases: [] } });
  assert.equal(workNeedsMetadata(complete), false);
  assert.equal(workNeedsMetadata({ ...doiOnly(), title: '10.1126/sciadv.aav5335' }), true, '题名等于 DOI 也算缺题名');
});

test('解析 OpenAlex / Crossref 元数据', () => {
  assert.deepEqual(
    parseOpenAlexMetadata({ title: 'A title', publication_year: 2019, primary_location: { source: { display_name: 'Science Advances' } }, authorships: [{ author: { display_name: 'Li Wei' } }] }),
    { title: 'A title', year: 2019, journal: 'Science Advances', authors: ['Li Wei'] },
  );
  assert.deepEqual(
    parseCrossrefMetadata({ title: ['Crossref 题名'], 'container-title': ['Physical Review Letters'], issued: { 'date-parts': [[2016, 2, 11]] }, author: [{ family: 'Abbott' }] }),
    { title: 'Crossref 题名', year: 2016, journal: 'Physical Review Letters', authors: ['Abbott'] },
  );
  assert.equal(parseOpenAlexMetadata({}), null);
});

test('只补缺失字段，不覆盖已有题名与年份', () => {
  const work = createWorkIdentity({ doi: '10.1000/y', title: '已有题名', authors: [], year: 2021, matchedBy: ['doi'], matchConfidence: 1, journal: { issn: null, issnL: null, title: null, aliases: [] } });
  const merged = mergeMetadata(work, { title: '新题名', year: 1999, journal: '期刊', authors: ['Zhang'] });
  assert.equal(merged.title, '已有题名');
  assert.equal(merged.year, 2021);
  assert.equal(merged.journal.title, '期刊', '缺期刊时补上');
  assert.deepEqual(merged.authors, ['Zhang'], '缺作者时补上');
});

test('回填顺序：OpenAlex 有题名就用，否则退回 Crossref；两者都失败返回 null', async () => {
  const ctx = createMockJobContext();
  const openAlexFirst = await createWorkMetadataFetcher({
    http: httpOf(url => url.includes('openalex')
      ? json({ title: 'OpenAlex 题名', publication_year: 2019, primary_location: { source: { display_name: 'Sci Adv' } } })
      : json({ message: { title: ['Crossref 题名'] } })),
  }).fetch(doiOnly(), ctx);
  assert.equal(openAlexFirst?.title, 'OpenAlex 题名');
  assert.equal(openAlexFirst?.journal, 'Sci Adv');

  const crossrefFallback = await createWorkMetadataFetcher({
    http: httpOf(url => url.includes('openalex') ? json({}) : json({ message: { title: ['Crossref 题名'], 'container-title': ['PRL'] } })),
  }).fetch(doiOnly(), ctx);
  assert.equal(crossrefFallback?.title, 'Crossref 题名');

  const none = await createWorkMetadataFetcher({ http: httpOf(() => ({ status: 404, headers: {}, body: '', url: 'x' })) }).fetch(doiOnly(), ctx);
  assert.equal(none, null);

  let called = 0;
  const noDoi = await createWorkMetadataFetcher({ http: httpOf(() => { called += 1; return json({}); }) })
    .fetch({ ...doiOnly(), doi: null }, ctx);
  assert.equal(noDoi, null);
  assert.equal(called, 0, '没有 DOI 时不发请求');
});
