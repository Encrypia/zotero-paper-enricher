import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { AffiliationRecord } from '../../src/contracts/affiliation.js';
import { fixtureProvenance } from '../../src/contracts/mocks/fixtures.js';
import {
  renderCitationCountCell,
  renderCountryCell,
  renderInstitutionCell,
  renderKeywordsCell,
  renderNoteCell,
  renderQuartileCell,
} from '../../src/ui/display.js';
import { metric } from './helpers.js';

const ok = { status: 'success' as const, error: null, note: null };
const notRequested = { status: 'not_requested' as const, error: null, note: null };

function record(institutionName: string, countryCode: string | null, countryName: string | null = null): AffiliationRecord {
  return {
    institutionName,
    rorId: null,
    countryCode,
    countryName,
    rawText: null,
    isCorresponding: null,
    provenance: fixtureProvenance({ provider: 'openalex' }),
  };
}

describe('补全窗口新增列', () => {
  it('国家列去重并按出现顺序显示', () => {
    const cell = renderCountryCell([
      record('清华大学', 'CN', 'China'),
      record('Tsinghua', 'CN', 'China'),
      record('MIT', 'US', 'United States'),
    ]);
    assert.equal(cell.tone, 'value');
    assert.equal(cell.text, '中国（CN）、美国（US）');
  });

  it('没有机构记录时国家与机构列显示占位而不是空白', () => {
    assert.equal(renderCountryCell([]).text, '—');
    assert.equal(renderInstitutionCell([]).text, '无');
  });

  it('机构列只显示数量，完整列表进 hint', () => {
    const cell = renderInstitutionCell([record('清华大学', 'CN'), record('MIT', 'US')]);
    assert.equal(cell.text, '2 所');
    assert.match(cell.hint ?? '', /MIT/);
  });

  it('分区列按模板展示，未查询时不渲染', () => {
    const metrics = [
      metric('jcr_quartile', 'Q1'),
      metric('cas_major', '1区'),
    ];
    assert.equal(renderQuartileCell(metrics, ok).text, '1区，—，JCR Q1');
    assert.equal(renderQuartileCell(metrics, ok, '{jcr_quartile} / {cas_major}').text, 'Q1 / 1区');
    assert.equal(renderQuartileCell(metrics, notRequested).tone, 'unqueried');
    assert.equal(renderQuartileCell([], ok).text, '—，—，—');
  });

  it('简记列区分有无，多版本给出条数', () => {
    assert.equal(renderNoteCell(0, null).text, '无');
    assert.equal(renderNoteCell(1, '一句话总结').text, '有');
    assert.equal(renderNoteCell(1, '一句话总结').hint, '一句话总结');
    assert.equal(renderNoteCell(2, null).text, '有（2 版）');
  });

  it('标签列截断显示并在 hint 里给出全部', () => {
    assert.equal(renderKeywordsCell([]).text, '无');
    const cell = renderKeywordsCell(['甲', '乙', '丙', '丁']);
    assert.equal(cell.text, '甲、乙、丙 等 4 个');
    assert.equal(cell.hint, '甲、乙、丙、丁');
  });

  it('引用数量列区分无数据与真实 0', () => {
    assert.equal(renderCitationCountCell(null, 'citing').text, '无');
    assert.equal(renderCitationCountCell(0, 'referenced').text, '0');
    assert.equal(renderCitationCountCell(12, 'citing').text, '12');
  });

  it('未抓完时提示里给出「已导入 X / 共 Y」，与进度条同一组数', () => {
    const partial = renderCitationCountCell(1124, 'referenced', true, false, 112);
    assert.equal(partial.text, '1124+');
    assert.match(partial.hint ?? '', /已导入 112 \/ 共 1124/);
    // 已抓完就不必再提进度；数量未知时也不编分母。
    assert.equal(/已导入/.test(renderCitationCountCell(37, 'citing', true, false, 37).hint ?? ''), false);
    assert.equal(/已导入/.test(renderCitationCountCell(null, 'citing', true, false, 0).hint ?? ''), false);
  });
  it('未查完时数字后加 +', () => {
    assert.equal(renderCitationCountCell(12, 'citing', true).text, '12+');
    // 明确零值不加「+」：它已经是确定的结果，续抓也不会变；
    // 未知（null）仍显示「无」，同样不暗示还有内容。
    assert.equal(renderCitationCountCell(0, 'referenced', true).text, '0');
    assert.equal(renderCitationCountCell(null, 'citing', true).text, '无');
    assert.match(renderCitationCountCell(12, 'citing', true).hint ?? '', /续抓/);
  });

  it('参考文献未按实际编号排序时加 🟨，可与 + 并存', () => {
    assert.equal(renderCitationCountCell(123, 'referenced', false, true).text, '123🟨');
    assert.equal(renderCitationCountCell(123, 'referenced', true, true).text, '123🟨+');
    assert.equal(renderCitationCountCell(123, 'citing', true, true).text, '123+');
    assert.match(renderCitationCountCell(123, 'referenced', false, true).hint ?? '', /未按实际参考文献编号排序/);
  });

  it('分区列还缺体系时加 +', () => {
    const metrics = [metric('jcr_quartile', 'Q1'), metric('cas_major', '1区')];
    const okState = { status: 'success' as const, error: null, note: null };
    assert.equal(renderQuartileCell(metrics, okState, null, true).text.endsWith('+'), true);
    assert.equal(renderQuartileCell(metrics, { status: 'not_requested', error: null, note: null }, null, true).text, '—+');
    assert.equal(renderQuartileCell(metrics, okState, null, false).text.endsWith('+'), false);
  });
});
