import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  cleanMarkup,
  collapseWhitespace,
  doisMatch,
  extractPdfAbstract,
  normalizeDoi,
} from '../../../src/modules/abstract/index.js';

describe('DOI 规范化', () => {
  it('去掉 URL / doi: 前缀并小写', () => {
    assert.equal(normalizeDoi('https://doi.org/10.1109/MEMB.2004.1360407'), '10.1109/memb.2004.1360407');
    assert.equal(normalizeDoi('doi:10.3390/bios12070457'), '10.3390/bios12070457');
    assert.equal(normalizeDoi('  10.3390/BIOS12070457 '), '10.3390/bios12070457');
  });

  it('缺失与非法值返回 null，不返回空串', () => {
    assert.equal(normalizeDoi(null), null);
    assert.equal(normalizeDoi(''), null);
    assert.equal(normalizeDoi('not-a-doi'), null);
  });

  it('两个缺失的 DOI 不算匹配', () => {
    assert.equal(doisMatch(null, null), false);
    assert.equal(doisMatch('10.1/a', null), false);
    assert.equal(doisMatch('10.1109/memb.2004.1360407', 'https://doi.org/10.1109/MEMB.2004.1360407'), true);
  });
});

describe('JATS / HTML 清洗', () => {
  it('保留段落并解码实体', () => {
    const text = cleanMarkup(
      '<jats:p>第一段 &amp; 背景</jats:p><jats:p>第二段 &lt;数据&gt;</jats:p>',
    );
    assert.equal(text, '第一段 & 背景\n\n第二段 <数据>');
  });

  it('行内标签变空格，<br> 变换行', () => {
    assert.equal(cleanMarkup('A <i>quick</i> fox<br/>jumps'), 'A quick fox\njumps');
    assert.equal(collapseWhitespace('  A \n\n B  '), 'A B');
  });

  it('null 与空串返回空串', () => {
    assert.equal(cleanMarkup(null), '');
    assert.equal(cleanMarkup('   '), '');
  });
});

const ENGLISH_PDF = [
  'Journal of Power Sources 512 (2024) 1-9',
  'Abstract',
  'Rechargeable zinc-air batteries need bifunctional catalysts to reach practical cycling life. We report a',
  'nitrogen-doped carbon framework with a narrow voltage gap of 0.68 V and stable operation over 500 hours,',
  'which offers a practical route toward high-energy-density aqueous devices for grid-scale storage.',
  'Keywords: zinc-air battery; bifunctional catalyst; oxygen reduction',
  '1. Introduction',
  'The development of renewable energy storage has accelerated in the past decade.',
].join('\n');

const CHINESE_PDF = [
  '某学报 2024 年第 3 期',
  '摘 要',
  '本文提出一种面向锌空气电池的双功能催化剂设计方法，通过氮掺杂碳骨架调控氧还原与析氧反应的活性位点，',
  '在宽电位窗口内实现 0.68 伏的电压差，并在 500 小时循环后保持稳定，为水系储能器件提供了可行路径。',
  '关键词：锌空气电池；双功能催化剂；氧还原',
  '引言',
  '可再生能源存储需求近年来快速增长。',
].join('\n');

describe('PDF 摘要边界', () => {
  it('英文首页按关键词结束边界截取', () => {
    const outcome = extractPdfAbstract(ENGLISH_PDF);
    assert.equal(outcome.status, 'extracted');
    if (outcome.status !== 'extracted') return;
    assert.ok(outcome.text.startsWith('Rechargeable zinc-air batteries'));
    assert.ok(!outcome.text.includes('Keywords'));
    assert.ok(!outcome.text.includes('Introduction'));
  });

  it('中文「摘要 / 关键词」同样识别（0.1.6 的 \\b 对 CJK 无效，这里已修正）', () => {
    const outcome = extractPdfAbstract(CHINESE_PDF);
    assert.equal(outcome.status, 'extracted');
    if (outcome.status !== 'extracted') return;
    assert.ok(outcome.text.startsWith('本文提出'));
    assert.ok(!outcome.text.includes('关键词'));
  });

  it('没有摘要标题时返回 no_heading', () => {
    assert.deepEqual(extractPdfAbstract('Some body text without a heading.'), { status: 'no_heading' });
  });

  it('结束边界不明确时返回 ambiguous_boundary，且不返回任何正文', () => {
    const text = [
      'Abstract',
      'This passage starts like an abstract but the page never marks where it ends, so it must not be guessed.',
      'The following lines are ordinary body text that would be wrong to store as an abstract.',
    ].join('\n');
    const outcome = extractPdfAbstract(text);
    assert.equal(outcome.status, 'ambiguous_boundary');
    assert.equal(Object.hasOwn(outcome, 'text'), false);
  });

  it('长度不足 80 字符时返回 out_of_range', () => {
    const text = ['Abstract', 'Short body.', 'Keywords: a; b'].join('\n');
    const outcome = extractPdfAbstract(text);
    assert.equal(outcome.status, 'out_of_range');
  });
});
