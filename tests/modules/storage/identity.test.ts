import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { TITLE_ONLY_CONFIDENCE_CEILING } from '../../../src/contracts/identity.js';
import {
  extractDoiCandidates,
  harvestIdentifiers,
  normalizeArxivId,
  normalizeDoi,
  normalizeOpenAlexId,
  normalizePmid,
  normalizeSemanticScholarId,
} from '../../../src/modules/storage/doi.js';
import {
  buildWorkIdentity,
  compareIdentity,
  strongIdentifierFields,
  workIdentityKey,
} from '../../../src/modules/storage/identity.js';
import { createJournalAliasTable, isValidIssn, normalizeIssn } from '../../../src/modules/storage/issn.js';
import { matchesIdentifierQuery } from '../../../src/modules/storage/zotero.js';
import { ITEM_KEY, LIBRARY, seedItem, setup } from './helpers.js';

const S2_ID = 'b'.repeat(40);

function recordFrom(fields: Record<string, string | null>, creators: Array<{ firstName: string | null; lastName: string | null; name: string | null; creatorType: string }> = []) {
  const init = seedItem({ fields });
  return {
    ref: { libraryId: init.libraryId ?? LIBRARY, itemKey: init.itemKey ?? ITEM_KEY },
    itemType: init.itemType ?? 'journalArticle',
    fields: { ...(init.fields ?? {}) },
    creators,
    tags: init.tags ?? [],
    collections: init.collections ?? [],
  };
}

describe('DOI 规范化（沿用 legacy/0.1.2 规则）', () => {
  it('去掉 doi.org 与 doi: 前缀、解码并小写', () => {
    assert.equal(normalizeDoi('https://doi.org/10.1000/ABC'), '10.1000/abc');
    assert.equal(normalizeDoi('http://dx.doi.org/10.1000/ABC'), '10.1000/abc');
    assert.equal(normalizeDoi('doi: 10.1000/ABC'), '10.1000/abc');
    assert.equal(normalizeDoi('  10.1000%2FABC  '), '10.1000/abc');
  });

  it('拒绝不合法的 DOI', () => {
    assert.equal(normalizeDoi('not-a-doi'), null);
    assert.equal(normalizeDoi('10.1/abc'), null);
    assert.equal(normalizeDoi(''), null);
    assert.equal(normalizeDoi(null), null);
  });

  it('从文本里提取 DOI 并清理结尾标点', () => {
    assert.deepEqual(extractDoiCandidates('见 https://doi.org/10.5555/ABC. 与 10.7777/xyz'), [
      '10.5555/abc',
      '10.7777/xyz',
    ]);
  });

  it('保留 DOI 内部括号，仅去掉外层未配对的右括号', () => {
    const doi = '10.1016/s0022-2860(99)00226-4';
    assert.deepEqual(extractDoiCandidates(`(${doi}).`), [doi]);
    assert.deepEqual(extractDoiCandidates('10.1000/abc(def)'), ['10.1000/abc(def)']);
    assert.deepEqual(harvestIdentifiers({fields:{DOI:doi,extra:`DOI: ${doi}`,url:`https://doi.org/${doi}`}}).conflicts, []);
    assert.equal(harvestIdentifiers({fields:{DOI:doi,extra:'DOI: 10.1000/different'}}).conflicts.length,1);
  });
});

describe('其他强标识规范化', () => {
  it('PMID', () => {
    assert.equal(normalizePmid('PMID: 12345678'), '12345678');
    assert.equal(normalizePmid('https://pubmed.ncbi.nlm.nih.gov/998877/'), '998877');
    assert.equal(normalizePmid('abc'), null);
  });

  it('arXiv 保留编号、去掉版本号', () => {
    assert.equal(normalizeArxivId('arXiv:2101.01234v2'), '2101.01234');
    assert.equal(normalizeArxivId('https://arxiv.org/abs/hep-th/9901001'), 'hep-th/9901001');
    assert.equal(normalizeArxivId('https://arxiv.org/pdf/2101.01234.pdf'), '2101.01234');
    assert.equal(normalizeArxivId('nope'), null);
  });

  it('OpenAlex 与 Semantic Scholar', () => {
    assert.equal(normalizeOpenAlexId('https://openalex.org/W123456789'), 'W123456789');
    assert.equal(normalizeOpenAlexId('w42'), 'W42');
    assert.equal(normalizeSemanticScholarId(S2_ID.toUpperCase()), S2_ID);
    assert.equal(normalizeSemanticScholarId('short'), null);
  });
});

describe('从字段与 Extra 解析标识', () => {
  it('解析 Extra 的 PMID/arXiv/OpenAlex/语义学者行', () => {
    const harvest = harvestIdentifiers({
      fields: {
        DOI: '10.1000/abc',
        extra: `PMID: 12345678\narXiv: 2101.01234v3\nOpenAlex: https://openalex.org/W123\nSemantic Scholar: ${S2_ID}`,
      },
    });
    assert.equal(harvest.doi, '10.1000/abc');
    assert.equal(harvest.pmid, '12345678');
    assert.equal(harvest.arxivId, '2101.01234');
    assert.equal(harvest.openAlexId, 'W123');
    assert.equal(harvest.semanticScholarId, S2_ID);
    assert.deepEqual(harvest.conflicts, []);
  });

  it('Extra 支持全角冒号', () => {
    const harvest = harvestIdentifiers({ fields: { extra: 'PMID：12345\narXiv：2101.01234' } });
    assert.equal(harvest.pmid, '12345');
    assert.equal(harvest.arxivId, '2101.01234');
  });

  it('同一标识出现不同值时记录冲突', () => {
    const harvest = harvestIdentifiers({
      fields: { DOI: '10.1000/abc', extra: `DOI: 10.9999/xyz\nPMID: 111\nPMID: 222` },
    });
    assert.equal(harvest.doi, '10.1000/abc');
    assert.equal(harvest.conflicts.length, 2);
    assert.match(harvest.conflicts[0] ?? '', /DOI 标识冲突/);
    assert.match(harvest.conflicts[1] ?? '', /PMID 标识冲突/);
  });

  it('FakeZotero 的标识查询与字段解析一致', () => {
    const record = recordFrom({ DOI: 'https://doi.org/10.1234/ABC', extra: 'PMID: 555' });
    assert.equal(matchesIdentifierQuery(record, {
      doi: '10.1234/abc',
      pmid: null,
      arxivId: null,
      openAlexId: null,
      semanticScholarId: null,
    }), true);
    assert.equal(matchesIdentifierQuery(record, {
      doi: null,
      pmid: '555',
      arxivId: null,
      openAlexId: null,
      semanticScholarId: null,
    }), true);
    assert.equal(matchesIdentifierQuery(record, {
      doi: null,
      pmid: null,
      arxivId: null,
      openAlexId: 'W1',
      semanticScholarId: null,
    }), false);
  });
});

describe('条目 → WorkIdentity', () => {
  it('强标识存在时置信度为 1，并按 libraryId/itemKey 绑定条目', () => {
    const built = buildWorkIdentity(recordFrom({ DOI: '10.1000/abc', title: 'T', date: '2024' }));
    assert.equal(built.identity.doi, '10.1000/abc');
    assert.equal(built.identity.matchConfidence, 1);
    assert.deepEqual(built.identity.matchedBy, ['zotero_item', 'doi']);
    assert.deepEqual(built.identity.item, { libraryId: LIBRARY, itemKey: ITEM_KEY });
    assert.equal(Object.hasOwn(built.identity.item ?? {}, 'itemID'), false);
    assert.equal(built.titleOnly, false);
  });

  it('题名 + 作者 + 年份：置信度 0.7，仍低于自动写入阈值', () => {
    const built = buildWorkIdentity(
      recordFrom(
        { DOI: '', ISSN: '', title: 'Attention Is All You Need', date: '2017-06-12' },
        [{ firstName: 'Ashish', lastName: 'Vaswani', name: null, creatorType: 'author' }],
      ),
    );
    assert.equal(built.identity.matchConfidence, 0.7);
    assert.equal(built.titleOnly, true);
    assert.deepEqual(built.identity.matchedBy, ['zotero_item', 'title_author_year']);
    assert.equal(strongIdentifierFields(built.identity).length, 0);
  });

  it('仅题名匹配的置信度不超过 0.5', () => {
    const built = buildWorkIdentity(
      recordFrom({ title: '只有题名', DOI: '', date: '', ISSN: '', publicationTitle: '' }, []),
    );
    assert.ok(built.identity.matchConfidence <= TITLE_ONLY_CONFIDENCE_CEILING);
    assert.equal(built.identity.matchConfidence, 0.4);
  });

  it('没有题名也没有标识时为 0.1，不虚构字段', () => {
    const built = buildWorkIdentity(
      recordFrom({ title: '', DOI: '', date: '', ISSN: '', publicationTitle: '' }, []),
    );
    assert.equal(built.identity.matchConfidence, 0.1);
    assert.equal(built.identity.title, null);
    assert.equal(built.identity.year, null);
    assert.equal(built.identity.doi, null);
    assert.deepEqual(built.identity.authors, []);
  });
});

describe('身份比较：必须结合作者与年份', () => {
  const base = {
    title: 'Attention Is All You Need',
    authors: ['Ashish Vaswani'],
    year: 2017,
  };

  it('DOI 一致直接 1；不一致判为冲突', () => {
    const equal = compareIdentity({ doi: 'https://doi.org/10.1000/ABC' }, { doi: '10.1000/abc' });
    assert.equal(equal.confidence, 1);
    assert.deepEqual(equal.matchedBy, ['doi']);
    const conflict = compareIdentity({ doi: '10.1000/abc' }, { doi: '10.9999/xyz' });
    assert.equal(conflict.confidence, 0);
    assert.match(conflict.conflicts[0] ?? '', /DOI 不一致/);
  });

  it('题名 + 作者 + 年份一致给 0.8', () => {
    const result = compareIdentity({ ...base }, { ...base });
    assert.equal(result.confidence, 0.8);
    assert.deepEqual(result.matchedBy, ['title_author_year']);
  });

  it('仅题名一致不超过上限', () => {
    const result = compareIdentity({ title: base.title }, { title: base.title });
    assert.ok(result.confidence <= TITLE_ONLY_CONFIDENCE_CEILING);
    assert.equal(result.confidence, 0.4);
  });

  it('作者或年份不一致时拒绝', () => {
    assert.equal(compareIdentity(base, { ...base, year: 2016 }).confidence, 0);
    assert.equal(compareIdentity(base, { ...base, authors: ['Someone Else'] }).confidence, 0);
  });

  it('PMID 一致也给最高置信度', () => {
    const result = compareIdentity({ pmid: 'PMID: 12345' }, { pmid: '12345' });
    assert.equal(result.confidence, 1);
    assert.deepEqual(result.matchedBy, ['pmid']);
  });
});

describe('ISSN 与期刊别名表', () => {
  it('规范化并校验 ISSN', () => {
    assert.equal(normalizeIssn('0378 5955'), '0378-5955');
    assert.equal(normalizeIssn('ISSN: 0378-5955'), '0378-5955');
    assert.equal(isValidIssn('0378-5955'), true);
    assert.equal(isValidIssn('0378-5954'), false);
    assert.equal(normalizeIssn('12-34'), null);
  });

  it('按 ISSN / ISSN-L / 题名解析，并支持导入别名', () => {
    const table = createJournalAliasTable([
      { issn: '0378-5955', issnL: '0378-5956', title: 'Hearing Research', aliases: ['Hear Res'] },
    ]);
    assert.equal(table.size(), 1);
    assert.equal(table.resolve({ issn: '0378-5955' }).issnL, '0378-5956');
    assert.equal(table.resolve({ issnL: '0378-5956' }).issn, '0378-5955');
    const byTitle = table.resolve({ title: 'hearing research' });
    assert.equal(byTitle.issn, '0378-5955');
    assert.equal(byTitle.title, 'Hearing Research');
    const byAlias = table.resolve({ title: 'HEAR RES' });
    assert.equal(byAlias.issn, '0378-5955');
  });

  it('导入报告区分成功、跳过与校验位问题', () => {
    const table = createJournalAliasTable();
    const report = table.importEntries([
      { issn: '0378-5955', title: 'Hearing Research' },
      { issn: '0378-5955', title: '重复条目' },
      { issn: 'not-an-issn' },
      { issn: '1234-5678', title: '校验位错误但语法合法' },
    ]);
    assert.equal(report.added, 2);
    assert.equal(report.skipped, 2);
    assert.ok(report.issues.some((issue) => issue.includes('校验位')));
    assert.equal(table.size(), 2);
  });

  it('条目的期刊身份优先使用 ISSN，并补充 ISSN-L 与缩写别名', () => {
    const table = createJournalAliasTable([
      { issn: '0378-5955', issnL: '0378-5956', title: 'Hearing Research', aliases: [] },
    ]);
    const init = seedItem({ fields: { ISSN: '0378-5955', publicationTitle: 'Hearing Research', journalAbbreviation: 'Hear Res' } });
    const record = recordFrom(init.fields ?? {}, init.creators);
    const built = buildWorkIdentity(record, table);
    assert.equal(built.identity.journal.issn, '0378-5955');
    assert.equal(built.identity.journal.issnL, '0378-5956');
    assert.equal(built.identity.journal.title, 'Hearing Research');
    assert.ok(built.identity.journal.aliases.includes('Hear Res'));
  });
});

describe('IdentityService 离线解析', () => {
  it('解析成功时返回 success 与本地来源', async () => {
    const { identity, ctx } = setup();
    const result = await identity.resolve({ libraryId: LIBRARY, itemKey: ITEM_KEY }, ctx);
    assert.equal(result.status, 'success');
    assert.equal(result.value?.doi, '10.1000/abc');
    assert.equal(result.provenance?.provider, 'plugin-storage');
    assert.equal(result.value?.item?.itemKey, ITEM_KEY);
  });

  it('标识冲突返回 partial 并说明原因', async () => {
    const { identity, ctx } = setup({
      items: [seedItem({ fields: { DOI: '10.1000/abc', extra: 'DOI: 10.9999/xyz' } })],
    });
    const result = await identity.resolve({ libraryId: LIBRARY, itemKey: ITEM_KEY }, ctx);
    assert.equal(result.status, 'partial');
    assert.match(result.note ?? '', /标识冲突/);
    assert.equal(result.value?.doi, '10.1000/abc');
  });

  it('条目不存在返回 notFound', async () => {
    const { identity, ctx } = setup();
    const result = await identity.resolve({ libraryId: LIBRARY, itemKey: 'MISSING' }, ctx);
    assert.equal(result.status, 'not_found');
    assert.equal(result.value, null);
  });

  it('缺少 ISSN 时期刊结果为 partial，提示需人工确认', async () => {
    const { identity, ctx } = setup({
      items: [seedItem({ fields: { ISSN: '', publicationTitle: '', journalAbbreviation: '' } })],
    });
    const result = await identity.resolveJournal({ libraryId: LIBRARY, itemKey: ITEM_KEY }, ctx);
    assert.equal(result.status, 'not_found');
    const withTitle = await setup({
      items: [seedItem({ fields: { ISSN: '', publicationTitle: '只有刊名' } })],
    }).identity.resolveJournal({ libraryId: LIBRARY, itemKey: ITEM_KEY }, ctx);
    assert.equal(withTitle.status, 'partial');
    assert.match(withTitle.note ?? '', /人工确认/);
    assert.equal(withTitle.value?.issn, null);
  });
});

describe('记录键', () => {
  it('优先使用强标识，退回题名与年份', () => {
    assert.equal(workIdentityKey({ doi: 'https://doi.org/10.1000/ABC' }), 'doi:10.1000/abc');
    assert.equal(workIdentityKey({ pmid: '123' }), 'pmid:123');
    assert.equal(workIdentityKey({ title: 'Example Title', year: 2024 }), 'title:example title|2024');
    assert.equal(workIdentityKey({}), null);
  });
});

it('出版社HTML页面路由不制造DOI冲突，真正不同DOI仍拒绝', () => {
 const result=harvestIdentifiers({fields:{DOI:'10.1515/zna-1968-1247',url:'https://www.degruyter.com/document/doi/10.1515/zna-1968-1247/html'}});
 assert.equal(result.doi,'10.1515/zna-1968-1247');assert.deepEqual(result.conflicts,[]);
 assert.ok(harvestIdentifiers({fields:{DOI:'10.1515/zna-1968-1247',url:'https://www.degruyter.com/document/doi/10.1515/another/html'}}).conflicts.length);
 assert.equal(normalizeDoi('10.1234/valid/html'),'10.1234/valid/html','raw DOI suffix must remain intact');
});
