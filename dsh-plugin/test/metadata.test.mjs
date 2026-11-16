import assert from 'node:assert/strict';
import test from 'node:test';
import {
  abstractFromInvertedIndex,
  enrichCandidates,
  fetchWorkMetadata,
  plainAbstract,
} from '../lib/metadata.js';

test('JATS 标签与实体被剥掉，压成一行', () => {
  const raw = '<jats:p>Surface <jats:italic>plasmon</jats:italic> resonance &amp; imaging.</jats:p>';
  assert.equal(plainAbstract(raw), 'Surface plasmon resonance & imaging.');
  assert.equal(plainAbstract(''), null);
  assert.equal(plainAbstract(null), null);
});

test('OpenAlex 倒排索引还原成正常语序', () => {
  const index = { Imaging: [0], single: [1], molecules: [2], 'with': [3], SPR: [4] };
  assert.equal(abstractFromInvertedIndex(index), 'Imaging single molecules with SPR');
  assert.equal(abstractFromInvertedIndex(null), null);
  assert.equal(abstractFromInvertedIndex({}), null);
});

test('Crossref 命中时取摘要与被引数，不再请求兜底', async () => {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    if (url.includes('crossref')) {
      return {
        ok: true,
        json: async () => ({
          message: { abstract: '<jats:p>Crossref abstract.</jats:p>', 'is-referenced-by-count': 12 },
        }),
      };
    }
    return { ok: true, json: async () => ({ topics: [{ display_name: 'Plasmonics' }] }) };
  };
  const result = await fetchWorkMetadata('10.1000/x', { fetchImpl });
  assert.equal(result.abstract, 'Crossref abstract.');
  assert.equal(result.citedBy, 12);
  assert.deepEqual(result.topics, ['Plasmonics']);
  assert.deepEqual(result.sources, ['crossref', 'openalex']);
  assert.deepEqual(result.missing, []);
  assert.equal(calls.length, 2);
});

test('Crossref 无摘要时用 OpenAlex 兜底；两边都缺则如实记录缺失', async () => {
  const fetchImpl = async (url) =>
    url.includes('crossref')
      ? { ok: true, json: async () => ({ message: {} }) }
      : { ok: true, json: async () => ({ abstract_inverted_index: { Fallback: [0], text: [1] } }) };
  const withFallback = await fetchWorkMetadata('10.1000/y', { fetchImpl });
  assert.equal(withFallback.abstract, 'Fallback text');

  const empty = await fetchWorkMetadata('10.1000/z', {
    fetchImpl: async () => ({ ok: true, json: async () => ({}) }),
  });
  assert.equal(empty.abstract, null);
  assert.ok(empty.missing.includes('无可用摘要'));
  assert.ok(empty.missing.includes('无主题概念'));
});

test('来源报错不抛异常，只记缺失', async () => {
  const result = await fetchWorkMetadata('10.1000/err', {
    fetchImpl: async () => ({ ok: false, status: 429 }),
  });
  assert.equal(result.abstract, null);
  assert.ok(result.missing.some((entry) => entry.startsWith('Crossref')));
  assert.ok(result.missing.some((entry) => entry.startsWith('OpenAlex')));
});

test('缺少 DOI 或没有 fetch 时安全返回', async () => {
  assert.ok((await fetchWorkMetadata('', {})).missing.includes('缺少 DOI'));
  // 显式给一个非函数，避免回落到 Node 自带 fetch 去打真实网络。
  const noFetch = await fetchWorkMetadata('10.1000/a', { fetchImpl: false });
  assert.ok(noFetch.missing.includes('当前运行时没有 fetch'));
});

test('批量补全按输入顺序返回，单条失败不影响其它', async () => {
  const fetchImpl = async (url) => {
    // DOI 在 URL 里被编码过，用不含分隔符的片段判断更稳。
    if (url.includes('10.1000%2Fok')) {
      return { ok: true, json: async () => ({ message: { abstract: 'A', 'is-referenced-by-count': 1 } }) };
    }
    return { ok: false, status: 500 };
  };
  const results = await enrichCandidates(['10.1000/ok', '10.1000/bad', '10.1000/ok'], { fetchImpl, concurrency: 2 });
  assert.equal(results.length, 3);
  assert.equal(results[0].abstract, 'A');
  assert.equal(results[1].abstract, null);
  assert.equal(results[2].abstract, 'A');
});
