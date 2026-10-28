import {renderCitationCountCell} from '../../src/ui/display.js';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createProviderError } from '../../src/contracts/errors.js';
import {
  DEFAULT_METRIC_TEMPLATE,
  renderMetricDisplay,
  renderTopBadge,
  topState,
} from '../../src/contracts/metrics.js';
import {
  renderAbstractCell,
  renderCitationsCell,
  renderCountCell,
  renderFulltextCell,
  renderImpactFactorCell,
  renderMetricsCell,
  renderProvenance,
  renderTopCell,
  previewMetricTemplate,
  formatFetchedAt,
  isRenderable,
  describeWriteStatus,
} from '../../src/ui/display.js';
import { describeError, sanitizeForUser } from '../../src/ui/messages.js';
import { sha256Hex } from '../../src/ui/hash.js';
import { abstractCandidate, metric } from './helpers.js';

const ok = { status: 'success' as const, error: null, note: null };
const notFound = { status: 'not_found' as const, error: null, note: '来源未收录' };
const notRequested = { status: 'not_requested' as const, error: null, note: null };

describe('三态显示：未查询 / 无数据 / 真实零值 / 失败', () => {
  it('未查询的字段不渲染', () => {
    const cell = renderCountCell(null, notRequested, '暂无');
    assert.equal(cell.tone, 'unqueried');
    assert.equal(cell.text, '');
    assert.equal(isRenderable(cell), false);
  });

  it('已查询无数据与真实零值显示不同', () => {
    const missing = renderCountCell(null, notFound, '暂无');
    const unknownValue = renderCountCell(null, ok, '暂无');
    const zero = renderCountCell(0, ok, '暂无');
    assert.equal(missing.tone, 'empty');
    assert.equal(missing.text, '—');
    assert.equal(unknownValue.tone, 'empty');
    assert.equal(unknownValue.hint, '来源未给出数值');
    assert.equal(zero.tone, 'value');
    assert.equal(zero.text, '0');
    assert.notEqual(missing.text, zero.text);
  });

  it('失败显示脱敏错误文案而不是堆栈', () => {
    const error = createProviderError({ status: 408, message: '请求超时\n    at fetch (E:\\src\\net.js:1:2)' });
    const cell = renderCountCell(null, { status: 'failed', error, note: null }, '暂无');
    assert.equal(cell.tone, 'failure');
    assert.match(cell.text, /网络超时/);
    assert.ok(!cell.text.includes('at fetch'));
    assert.ok(!cell.text.includes('E:\\'));
  });

  it('部分完成的说明保留在提示里', () => {
    const cell = renderCountCell(12, { status: 'partial', error: null, note: '分页截断' }, '暂无');
    assert.equal(cell.tone, 'partial');
    assert.equal(cell.text, '12');
    assert.equal(cell.hint, '分页截断');
  });
});

describe('摘要与全文状态', () => {
  it('已有摘要时不显示候选', () => {
    const cell = renderAbstractCell({ status: 'success', value: abstractCandidate(), error: null, note: null }, '原有摘要');
    assert.equal(cell.tone, 'value');
    assert.match(cell.text, /已有 4 字/);
  });

  it('已查询无摘要显示明确文案', () => {
    const cell = renderAbstractCell({ status: 'not_found', value: null, error: null, note: '来源未收录' }, null);
    assert.equal(cell.tone, 'empty');
    assert.equal(cell.text, '未找到原文摘要');
  });

  it('需要复核的候选摘要标记为部分完成', () => {
    const cell = renderAbstractCell(
      { status: 'success', value: abstractCandidate('x'.repeat(60), true), error: null, note: null },
      null,
    );
    assert.equal(cell.tone, 'partial');
    assert.match(cell.hint ?? '', /仅题名匹配/);
  });

  it('扫描件与仅有附件记录单独提示', () => {
    const scannedCandidate = renderFulltextCell({
      status: 'success',
      value: {
        identity: { item: null } as never,
        attachment: null,
        file: null,
        source: 'local_attachment',
        provenance: { provider: 'local', sourceUrl: null, fetchedAt: '2026-01-02T00:00:00.000Z', schemaVersion: '1.1.0', method: null, note: null },
        attachmentRecordOnly: false,
        ocrRequired: true,
        notes: [],
      },
      error: null,
      note: null,
    });
    assert.equal(scannedCandidate.tone, 'partial');
    assert.equal(scannedCandidate.text, '需要 OCR');
  });
});

describe('指标模板与 Top 三态', () => {
  it('已查询但无指标时输出空槽组合', () => {
    const cell = renderMetricsCell([], { status: 'success', error: null, note: null });
    assert.equal(cell.tone, 'empty');
    assert.equal(cell.text, '—，—，—');
  });

  it('按模板渲染分区并标注年份体系', () => {
    const metrics = [metric('cas_major', 'Q1'), metric('cas_minor', 'Q2', { subject: '遥感' }), metric('jcr_quartile', 'Q1')];
    const cell = renderMetricsCell(metrics, { status: 'success', error: null, note: null });
    assert.equal(cell.tone, 'value');
    assert.equal(cell.text, renderMetricDisplay(metrics, DEFAULT_METRIC_TEMPLATE));
    const custom = renderMetricsCell(metrics, { status: 'success', error: null, note: null }, { template: '{jcr_quartile}（{metric_year}）' });
    assert.equal(custom.text, 'Q1（2025）');
  });

  it('模板不合法时回退默认模板而不是报错', () => {
    const metrics = [metric('jcr_quartile', 'Q1')];
    const cell = renderMetricsCell(metrics, { status: 'success', error: null, note: null }, { template: '{unknown}' });
    assert.equal(cell.text, renderMetricDisplay(metrics, DEFAULT_METRIC_TEMPLATE));
  });

  it('Top 三态：🔥 / 空 / ?', () => {
    assert.equal(renderTopCell(true, ok).text, renderTopBadge('yes'));
    assert.equal(renderTopCell(false, ok).text, '');
    assert.equal(renderTopCell(null, ok).text, '?');
    assert.equal(topState({ topJournal: true } as never), 'yes');
    const unqueried = renderTopCell(null, notRequested);
    assert.equal(unqueried.tone, 'unqueried');
  });

  it('IF 是独立字段，缺失显示空槽', () => {
    const missing = renderImpactFactorCell([], { status: 'success', error: null, note: null });
    assert.equal(missing.text, '—');
    const value = renderImpactFactorCell([metric('jif', null, { value: 12.34 })], { status: 'success', error: null, note: null });
    assert.equal(value.text, '12.3');
  });

  it('模板预览给出问题清单与样例', () => {
    const bad = previewMetricTemplate('{nope}');
    assert.equal(bad.ok, false);
    assert.ok(bad.issues.length > 0);
    const good = previewMetricTemplate(DEFAULT_METRIC_TEMPLATE);
    assert.equal(good.ok, true);
    assert.equal(good.sample, '1区，2区，JCR Q1');
  });
});

describe('引文与来源', () => {
  it('不同来源的计数分别展示，来自同一次统计', () => {
    const cell = renderCitationsCell({
      status: 'success',
      value: {
        statistics: {
          work: { item: null } as never,
          perSource: [{ provider: 'openalex', count: 12, fetchedAt: '2026-01-02T00:00:00.000Z' }],
          preferredSource: 'openalex',
          citingWorks: 0,
          referencedWorks: 12,
          coCitations: null,
          sharedReferences: null,
        },
        cachedCiting: false,
        cachedReferenced: false,
      },
      error: null,
      note: null,
    });
    assert.equal(cell.text, '被引 0 · 参考文献 12');
    assert.match(cell.hint ?? '', /未完整缓存/);
  });

  it('抓取时间固定格式，缺失时为时间未知', () => {
    assert.equal(formatFetchedAt('2026-01-02T03:04:05.000Z'), '2026-01-02 03:04 UTC');
    assert.equal(formatFetchedAt(null), '时间未知');
    assert.equal(renderProvenance(null), null);
    assert.equal(
      renderProvenance({
        provider: 'crossref',
        sourceUrl: null,
        fetchedAt: '2026-01-02T03:04:05.000Z',
        schemaVersion: '1.1.0',
        method: null,
        note: null,
      }),
      'crossref · 2026-01-02 03:04 UTC',
    );
  });

  it('写入状态有中文文案', () => {
    assert.equal(describeWriteStatus('written'), '已写入');
    assert.equal(describeWriteStatus('conflict'), '写入冲突');
  });
});

describe('用户文案脱敏', () => {
  it('去掉堆栈、路径与密钥', () => {
    const text = 'TypeError: boom\n    at run (E:\\data\\app.js:1:2)\n    at next (C:\\x.js:3:4)';
    assert.equal(sanitizeForUser(text), 'boom');
    assert.match(sanitizeForUser('调用失败 api_key=abcdefgh12345678'), /\[REDACTED\]/);
    assert.match(sanitizeForUser('读取 E:\\data\\secret.txt 失败'), /内部路径已省略/);
  });

  it('错误文案带错误码中文名', () => {
    const error = createProviderError({ status: 429, message: 'too many requests' });
    assert.match(describeError(error), /请求被限流/);
  });

  it('超长消息截断', () => {
    const long = 'A'.repeat(500);
    assert.ok(sanitizeForUser(long).length <= 160);
  });
});

describe('材料哈希', () => {
  it('sha256 与标准向量一致', () => {
    assert.equal(sha256Hex('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    assert.equal(
      sha256Hex(''),
      'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    );
    assert.notEqual(sha256Hex('摘要 A'), sha256Hex('摘要 B'));
  });
});

it('空和零不带续抓或未排序标记，非零可同时显示*+',()=>{
 assert.equal(renderCitationCountCell(null,'referenced',true,true).text,'无');
 assert.equal(renderCitationCountCell(0,'referenced',true,true).text,'0');
 assert.equal(renderCitationCountCell(12,'referenced',true,true).text,'12*+');
});
