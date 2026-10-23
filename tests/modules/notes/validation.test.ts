import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fragmentLocator, sectionLocator } from '../../../src/contracts/evidence.js';
import { createJournalIdentity, createWorkIdentity } from '../../../src/contracts/identity.js';
import { createPaperMaterial } from '../../../src/contracts/material.js';
import { fixtureProvenance } from '../../../src/contracts/mocks/index.js';
import type { AiNote } from '../../../src/contracts/notes.js';
import { validateNote } from '../../../src/contracts/notes.js';
import {
  buildNoteFromDraft,
  buildRemark,
  ensureAbstractOnlyUnknowns,
  findUnsupportedNumbers,
  groundingRatio,
  mergeRemark,
  normalizeForMatch,
  numericTokens,
  parseRemark,
  readRawNote,
  resolveNoteMaterial,
} from '../../../src/modules/notes/index.js';

function note(patch: Partial<AiNote> = {}): AiNote {
  return {
    oneLine: '一句话',
    problem: null,
    method: null,
    keyFindings: [],
    limitations: [],
    readingValue: null,
    unknownFields: [],
    evidenceRefs: ['abstract'],
    abstractOnly: true,
    authorClaims: [],
    aiInterpretation: [],
    model: 'fake-model',
    promptVersion: 'notes-prompt-1',
    materialHash: 'a'.repeat(64),
    generatedAt: '2026-01-02T03:04:05.000Z',
    coverage: 'abstract_only',
    schemaVersion: '1.0.0',
    ...patch,
  };
}

describe('数值归一化', () => {
  it('全角数字、百分号与千分位统一为半角', () => {
    assert.equal(normalizeForMatch('４５．２％'), '45.2%');
    assert.equal(normalizeForMatch('1,200 名受试者'), '1200 名受试者');
    assert.equal(normalizeForMatch('45.2 %'), '45.2%');
  });

  it('抽取数值结论时保留单位并去重', () => {
    assert.deepEqual(numericTokens('提升 45.2％、1,200 例、共 2 组、提升 45.2%'), ['45.2%', '1200', '2']);
  });

  it('材料中存在的数值可通过，缺失的数值被报告', () => {
    const corpus = '准确率提升 45.2%，纳入 1,200 名受试者。';
    const supported = note({
      oneLine: '准确率提升 45.2％',
      keyFindings: ['纳入 1200 名受试者'],
    });
    assert.deepEqual(findUnsupportedNumbers(supported, corpus), []);

    const fabricated = note({ keyFindings: ['准确率提升 37.5%'] });
    const issues = findUnsupportedNumbers(fabricated, corpus);
    assert.equal(issues.length, 1);
    assert.equal(issues[0]?.field, 'keyFindings');
    assert.match(issues[0]?.reason ?? '', /37\.5%/);
  });

  it('数值结论出现在 AI 解读里同样需要材料支持', () => {
    const issues = findUnsupportedNumbers(note({ aiInterpretation: ['预计可提速 3 倍'] }), '准确率提升 45.2%。');
    assert.equal(issues.length, 1);
    assert.equal(issues[0]?.field, 'aiInterpretation');
  });
});

describe('材料定位', () => {
  it('作者论述必须能在材料中定位', () => {
    const corpus = '本研究提出一种稀疏注意力方法，在三个基准数据集上评估。';
    assert.ok(groundingRatio('提出稀疏注意力方法', corpus) > 0.5);
    assert.ok(groundingRatio('采用双盲随机对照试验覆盖多中心队列', corpus) < 0.5);
  });

  it('简记证据必须来自输入材料', () => {
    const issues = validateNote(
      note({ evidenceRefs: ['ev-not-in-input'], abstractOnly: false, unknownFields: [] }),
      ['abstract'],
      [],
    );
    assert.equal(issues.length, 1);
    assert.match(issues[0]?.reason ?? '', /不在输入材料中/);
  });

  it('仅摘要材料不得引用全文证据', () => {
    const issues = validateNote(
      note({ evidenceRefs: ['frag-1'], unknownFields: ['method'] }),
      ['abstract', 'frag-1'],
      ['abstract'],
    );
    assert.equal(issues.length, 1);
    assert.match(issues[0]?.reason ?? '', /仅摘要材料不得引用全文证据/);
  });

  it('仅摘要时依赖全文的字段为空必须写入 unknownFields', () => {
    const ensured = ensureAbstractOnlyUnknowns(note({ method: null, keyFindings: [], limitations: [] }));
    assert.deepEqual(ensured.unknownFields.sort(), ['keyFindings', 'limitations', 'method']);
  });
});

describe('材料解析', () => {
  const identity = createWorkIdentity({
    item: { libraryId: 1, itemKey: 'AAAA1111' },
    title: '示例',
    journal: createJournalIdentity({}),
    doi: null,
    pmid: null,
    arxivId: null,
    openAlexId: null,
    semanticScholarId: null,
    authors: [],
    year: null,
    matchedBy: [],
    matchConfidence: 1,
  });

  it('默认只用摘要，即使材料里带全文', () => {
    const material = createPaperMaterial({
      identity,
      abstractText: '摘要正文。',
      locatedText: {
        fragments: [
          { fragmentId: 'frag-1', text: '正文第一段。', locator: fragmentLocator('frag-1') },
          { fragmentId: 'frag-2', text: '正文第二段。', locator: sectionLocator('Results') },
        ],
        characterCount: 12,
        pageCount: null,
        ocrRequired: false,
        provenance: fixtureProvenance(),
      },
      materialHash: 'b'.repeat(64),
    });

    const resolved = resolveNoteMaterial(material, false);
    assert.ok(resolved);
    assert.equal(resolved.abstractOnly, true);
    assert.equal(resolved.materials.length, 1);
    assert.deepEqual(resolved.evidenceIds, ['abstract']);
    assert.ok(resolved.warnings.some((warning) => warning.includes('全文')));
  });

  it('显式使用全文时证据 id 直接用 04 的 fragmentId，不伪造页码', () => {
    const material = createPaperMaterial({
      identity,
      abstractText: null,
      locatedText: {
        fragments: [
          { fragmentId: 'frag-1', text: '正文第一段。', locator: fragmentLocator('frag-1') },
          { fragmentId: 'frag-2', text: '正文第二段。', locator: sectionLocator('Discussion') },
        ],
        characterCount: 12,
        pageCount: null,
        ocrRequired: false,
        provenance: fixtureProvenance(),
      },
      materialHash: 'b'.repeat(64),
    });

    const resolved = resolveNoteMaterial(material, true);
    assert.ok(resolved);
    assert.equal(resolved.abstractOnly, false);
    assert.deepEqual(resolved.evidenceIds, ['frag-1', 'frag-2']);
    assert.ok(resolved.materials.every((item) => item.kind === 'fulltext'));
    assert.ok(resolved.materials.every((item) => !/\d+ 页|page \d+/i.test(item.text)));
  });

  it('没有摘要也没有全文时返回 null', () => {
    const material = createPaperMaterial({ identity, abstractText: null, locatedText: null, materialHash: 'c'.repeat(64) });
    assert.equal(resolveNoteMaterial(material, true), null);
  });
});

describe('模型输出清洗', () => {
  it('占位文本视为缺失，避免把“未知”写进卡片', () => {
    const draft = readRawNote({
      oneLine: ' 一句话 ',
      problem: '未知',
      method: 'N/A',
      keyFindings: ['发现一', '', '发现一'],
      limitations: ['局限一', '局限二', '局限三', '局限四'],
      readingValue: '值得读',
      unknownFields: ['method'],
      evidenceRefs: ['abstract', 'abstract'],
      authorClaims: [],
      aiInterpretation: [],
    });

    assert.equal(draft.oneLine, '一句话');
    assert.equal(draft.problem, null);
    assert.equal(draft.method, null);
    assert.deepEqual(draft.keyFindings, ['发现一']);
    assert.equal(draft.limitations.length, 3);
    assert.deepEqual(draft.evidenceRefs, ['abstract']);
  });

  it('生成简记时记录溯源字段', () => {
    const draft = readRawNote({ oneLine: '一句话', evidenceRefs: ['abstract'] });
    const built = buildNoteFromDraft(draft, {
      model: 'fake-model',
      promptVersion: 'notes-prompt-1',
      materialHash: 'd'.repeat(64),
      generatedAt: '2026-01-02T03:04:05.000Z',
      coverage: 'abstract_only',
      abstractOnly: true,
    });

    assert.equal(built.model, 'fake-model');
    assert.equal(built.promptVersion, 'notes-prompt-1');
    assert.equal(built.materialHash, 'd'.repeat(64));
    assert.equal(built.coverage, 'abstract_only');
    assert.equal(built.abstractOnly, true);
    assert.ok(built.schemaVersion.length > 0);
  });
});

describe('remark 合并', () => {
  it('只保留第一句并限制长度', () => {
    assert.equal(buildRemark('第一句。第二句。'), '第一句。');
    assert.equal(buildRemark('   '), null);
    const long = `${'字'.repeat(200)}`;
    assert.ok((buildRemark(long) ?? '').length <= 120);
  });

  it('按行匹配，Linter 重排 extra 也能识别', () => {
    assert.equal(parseRemark('arXiv: 2401.00001\nremark: 已有\nPMID: 1'), '已有');
    assert.equal(parseRemark('arXiv: 2401.00001'), null);
  });

  it('已有内容不覆盖，用户确认后才覆盖', () => {
    const occupied = mergeRemark('remark: 已有', '新的');
    assert.equal(occupied.action, 'occupied');
    assert.equal(occupied.extra, 'remark: 已有');

    const overwritten = mergeRemark('remark: 已有', '新的', true);
    assert.equal(overwritten.action, 'overwritten');
    assert.equal(overwritten.extra, 'remark: 新的');
    assert.equal(overwritten.existing, '已有');
  });

  it('空 remark 行被填充，缺失时追加且保持行尾风格', () => {
    assert.deepEqual(mergeRemark('remark:', '新的'), { action: 'filled', extra: 'remark: 新的', existing: null });
    assert.deepEqual(mergeRemark('PMID: 1\r\n', '新的'), {
      action: 'inserted',
      extra: 'PMID: 1\r\nremark: 新的\r\n',
      existing: null,
    });
  });
});
