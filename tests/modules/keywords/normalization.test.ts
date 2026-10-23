import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createAliasTable } from '../../../src/modules/keywords/alias.js';
import { collectAuthorKeywords, parseExtraKeywords } from '../../../src/modules/keywords/author.js';
import { createNewTermCollector } from '../../../src/modules/keywords/new-terms.js';
import {
  countOccurrences,
  countTermMatches,
  detectLanguage,
  isPluginTag,
  normalizeTerm,
  splitKeywordList,
} from '../../../src/modules/keywords/text.js';
import { createMemoryVocabularyStore, resolveCandidateTerm } from '../../../src/modules/keywords/vocabulary.js';

describe('文本归一化', () => {
  it('全角、大小写与空白归一为同一个词', () => {
    assert.equal(normalizeTerm(' ＤＥＥＰ　ＬＥＡＲＮＩＮＧ '), 'deep learning');
    assert.equal(normalizeTerm('Deep Learning'), 'deep learning');
    assert.equal(normalizeTerm('深度学习'), '深度学习');
  });

  it('不做词干化或相似度折叠，连字符与词形差异保留', () => {
    assert.equal(normalizeTerm('BERT-based'), 'bert-based');
    assert.notEqual(normalizeTerm('BERT'), normalizeTerm('BERT-based'));
    assert.notEqual(normalizeTerm('BERT'), normalizeTerm('RoBERTa'));
  });

  it('语言判定区分中英术语', () => {
    assert.equal(detectLanguage('深度学习'), 'zh');
    assert.equal(detectLanguage('deep learning'), 'en');
    assert.equal(detectLanguage('BERT'), 'en');
    assert.equal(detectLanguage('12345'), null);
  });

  it('作者关键词分隔符与命中次数', () => {
    assert.deepEqual(splitKeywordList('BERT; RoBERTa、transformer，深度学习'), [
      'BERT',
      'RoBERTa',
      'transformer',
      '深度学习',
    ]);
    assert.equal(countOccurrences('bert roberta bert', 'bert'), 3);
    assert.equal(countTermMatches('bert roberta bert', 'bert'), 2);
    assert.equal(countTermMatches('bert-based bert', 'bert'), 2);
    assert.equal(countTermMatches('深度学习 深度学习', '深度学习'), 2);
  });

  it('识别 pe/ 命名空间标签', () => {
    assert.equal(isPluginTag('pe/BERT'), true);
    assert.equal(isPluginTag(' PE/BERT '), true);
    assert.equal(isPluginTag('BERT'), false);
  });
});

describe('作者关键词来源', () => {
  it('extra 的 keywords: 行优先于条目 tags', () => {
    const collection = collectAuthorKeywords({
      extra: 'title: 示例\nkeywords: BERT; RoBERTa\nDOI: 10.1/x',
      tags: ['标签词'],
    });
    assert.deepEqual(collection.terms, ['BERT', 'RoBERTa']);
    assert.deepEqual(collection.fromTags, ['标签词']);
    assert.ok(collection.notes.some((note) => note.includes('tags 仅作参考')));
  });

  it('没有 keywords: 行时退回条目 tags，并排除 pe/ 标签', () => {
    const collection = collectAuthorKeywords({
      extra: 'title: 示例',
      tags: ['pe/BERT', '用户标签', ''],
    });
    assert.deepEqual(collection.terms, ['用户标签']);
    assert.deepEqual(collection.excludedTags, ['pe/BERT']);
    assert.deepEqual(collection.evidenceRefs, ['author:tag:用户标签']);
  });

  it('Linter 重排 extra 行序不影响解析', () => {
    assert.deepEqual(parseExtraKeywords('DOI: 10.1/x\nkeywords: 深度学习\ntitle: 示例'), ['深度学习']);
    assert.deepEqual(parseExtraKeywords('title: 示例\nDOI: 10.1/x\nKeywords: 深度学习'), ['深度学习']);
  });

  it('全角冒号与重复词去重', () => {
    const collection = collectAuthorKeywords({ extra: 'keywords：ＢＥＲＴ；bert；RoBERTa', tags: [] });
    assert.deepEqual(collection.terms, ['ＢＥＲＴ', 'RoBERTa']);
  });
});

describe('别名表与同义词合并', () => {
  it('没有别名表时同义的中英术语各自保留，不自动合并', () => {
    const vocabulary = createMemoryVocabularyStore();
    const aliases = createAliasTable({ entries: [] }).table;
    const zh = resolveCandidateTerm({
      term: '深度学习',
      origin: 'author',
      category: 'topics',
      evidenceRefs: ['e1'],
      vocabulary,
      aliases,
    });
    const en = resolveCandidateTerm({
      term: 'deep learning',
      origin: 'author',
      category: 'topics',
      evidenceRefs: ['e2'],
      vocabulary,
      aliases,
    });
    assert.notEqual(zh.normalized, en.normalized);
    assert.equal(zh.isNew, true);
    assert.equal(en.isNew, true);
    assert.equal(zh.language, 'zh');
    assert.equal(en.language, 'en');
  });

  it('只有显式别名映射才合并，并标记来源 alias', () => {
    const vocabulary = createMemoryVocabularyStore();
    const aliases = createAliasTable({ entries: [{ alias: 'deep learning', canonical: '深度学习' }] }).table;
    const merged = resolveCandidateTerm({
      term: 'Deep Learning',
      origin: 'author',
      category: 'topics',
      evidenceRefs: ['e1'],
      vocabulary,
      aliases,
    });
    assert.equal(merged.normalized, '深度学习');
    assert.equal(merged.source, 'alias');
    assert.equal(merged.isNew, false);
  });

  it('名字相近的不同方法不会被合并', () => {
    const aliases = createAliasTable({ entries: [] }).table;
    const vocabulary = createMemoryVocabularyStore();
    const terms = ['BERT', 'RoBERTa', 'BERT-based', 'Roberta-large'].map((term) =>
      resolveCandidateTerm({ term, origin: 'model', category: 'methods', evidenceRefs: [], vocabulary, aliases }),
    );
    assert.equal(new Set(terms.map((term) => term.normalized)).size, 4);
  });

  it('冲突映射、自映射与环都被拒绝并给出原因', () => {
    const build = createAliasTable({
      entries: [
        { alias: 'DL', canonical: 'deep learning' },
        { alias: 'DL', canonical: '深度学习' },
        { alias: 'same', canonical: 'SAME' },
        { alias: 'a', canonical: 'b' },
        { alias: 'b', canonical: 'a' },
      ],
    });
    assert.equal(build.report.accepted, 2);
    assert.equal(build.report.rejected.length, 3);
    assert.ok(build.report.rejected.some((issue) => issue.reason.includes('只能指向一个规范词')));
    assert.ok(build.report.rejected.some((issue) => issue.reason.includes('相同')));
    assert.ok(build.report.rejected.some((issue) => issue.reason.includes('环')));
  });

  it('超过 500 条时提示改用文件维护', () => {
    const entries = Array.from({ length: 501 }, (_, index) => ({
      alias: `alias-${index}`,
      canonical: `canonical-${index}`,
    }));
    const build = createAliasTable({ entries });
    assert.equal(build.report.entryCount, 501);
    assert.equal(build.report.exceedsLimit, true);
    assert.ok(build.report.warnings.some((warning) => warning.includes('文件')));
  });
});

describe('新词容器', () => {
  const base = { language: 'en', category: 'topics' as const, itemKey: '1/A', at: '2026-01-02T03:04:05.000Z' };

  it('按词去重计数，同词重复出现只占一个位置', () => {
    const collector = createNewTermCollector({ capacity: 3 });
    assert.equal(collector.add({ ...base, term: 'BERT', normalized: 'bert', source: 'author' }), 'added');
    assert.equal(collector.add({ ...base, term: 'bert', normalized: 'bert', source: 'model' }), 'existing');
    assert.equal(collector.size, 1);
    assert.equal(collector.entries()[0]?.count, 2);
  });

  it('容量满后返回 full，且不再增加条目', () => {
    const collector = createNewTermCollector({ capacity: 2 });
    collector.add({ ...base, term: 'a', normalized: 'a', source: 'author' });
    collector.add({ ...base, term: 'b', normalized: 'b', source: 'author' });
    assert.equal(collector.isFull, true);
    assert.equal(collector.add({ ...base, term: 'c', normalized: 'c', source: 'author' }), 'full');
    assert.equal(collector.size, 2);
  });

  it('空词无效，可单独移除已确认词', () => {
    const collector = createNewTermCollector({ capacity: 5 });
    assert.equal(collector.add({ ...base, term: '  ', normalized: '', source: 'author' }), 'invalid');
    collector.add({ ...base, term: 'BERT', normalized: 'bert', source: 'author' });
    assert.equal(collector.remove('bert'), true);
    assert.equal(collector.size, 0);
  });
});

describe('候选解析与词库命中', () => {
  it('命中词库时标记 extracted，并保留原文术语', () => {
    const vocabulary = createMemoryVocabularyStore([
      {
        normalized: 'deep learning',
        display: 'Deep Learning',
        language: 'en',
        categories: ['methods'],
        aliases: [],
        sources: ['author'],
        firstSeenAt: '2026-01-02T03:04:05.000Z',
        lastSeenAt: '2026-01-02T03:04:05.000Z',
        occurrences: 1,
      },
    ]);
    const aliases = createAliasTable({ entries: [] }).table;
    const candidate = resolveCandidateTerm({
      term: 'deep learning',
      origin: 'model',
      category: 'topics',
      evidenceRefs: ['abstract'],
      vocabulary,
      aliases,
    });
    assert.equal(candidate.source, 'extracted');
    assert.equal(candidate.term, 'deep learning');
    assert.equal(candidate.canonicalDisplay, 'Deep Learning');
    assert.equal(candidate.category, 'methods');
    assert.equal(candidate.isNew, false);
  });

  it('未命中词库的模型词保留 model 来源且仍标记为新词', () => {
    const candidate = resolveCandidateTerm({
      term: 'Graph Neural Network',
      origin: 'model',
      category: 'methods',
      evidenceRefs: [],
      vocabulary: createMemoryVocabularyStore(),
      aliases: createAliasTable({ entries: [] }).table,
    });
    assert.equal(candidate.source, 'model');
    assert.equal(candidate.isNew, true);
    assert.equal(candidate.originLabel, 'AI 推断');
  });

  it('同名不同义：同一写法在不同类别下保留各自类别，不被静默合并成一个含义', () => {
    const vocabulary = createMemoryVocabularyStore([
      {
        normalized: 'transformer',
        display: 'Transformer',
        language: 'en',
        categories: ['methods', 'objects'],
        aliases: [],
        sources: ['author'],
        firstSeenAt: '2026-01-02T03:04:05.000Z',
        lastSeenAt: '2026-01-02T03:04:05.000Z',
        occurrences: 2,
      },
    ]);
    const aliases = createAliasTable({ entries: [] }).table;
    const asObject = resolveCandidateTerm({
      term: 'Transformer',
      origin: 'model',
      category: 'objects',
      evidenceRefs: [],
      vocabulary,
      aliases,
    });
    assert.equal(asObject.category, 'objects');
    assert.deepEqual(vocabulary.get('transformer')?.categories, ['methods', 'objects']);
    assert.equal(vocabulary.size(), 1);
  });

  it('不同写法即使含义相同也各自独立，只有别名表能合并', () => {
    const vocabulary = createMemoryVocabularyStore();
    const aliases = createAliasTable({ entries: [] }).table;
    const a = resolveCandidateTerm({
      term: 'CNN',
      origin: 'author',
      category: 'methods',
      evidenceRefs: ['e1'],
      vocabulary,
      aliases,
    });
    const b = resolveCandidateTerm({
      term: 'Convolutional Neural Network',
      origin: 'author',
      category: 'methods',
      evidenceRefs: ['e2'],
      vocabulary,
      aliases,
    });
    assert.notEqual(a.normalized, b.normalized);
  });
});
