import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  classifyErrorCode,
  createProviderError,
  isTerminalStatus,
  hasUsableValue,
  isOutcomeStatus,
  OUTCOME_STATUSES,
  redactSecrets,
  createProvenance,
  isValidProviderResult,
  partial,
  succeeded,
  failed,
  notFound,
  pageLocator,
  sectionLocator,
  createEvidence,
  identityAllowsAutomaticWrite,
  hasStrongIdentifier,
  createWorkIdentity,
  itemRefKey,
  canUseDraftMode,
  shouldWriteAbstract,
  formatMetricLabel,
  formatMetricValue,
  forbidCrossSourceSum,
  validateNote,
  materialCoverage,
  createPaperMaterial,
  formatMetricValue as metricValue,
  namespacedTag,
  USER_TAG_NAMESPACE,
  PLUGIN_TAG_NAMESPACE,
  isCompatibleSchemaVersion,
  CONTRACTS_VERSION,
} from '../../src/contracts/index.js';
import type { JournalMetric } from '../../src/contracts/metrics.js';
import type { AiNote } from '../../src/contracts/notes.js';
import { fixtureIdentity, fixtureProvenance } from '../../src/contracts/mocks/index.js';

void USER_TAG_NAMESPACE;
void metricValue;

describe('状态契约', () => {
  it('终态判定不把 not_requested / running 当作结束', () => {
    assert.equal(isTerminalStatus('running'), false);
    assert.equal(isTerminalStatus('not_requested'), false);
    for (const status of ['success', 'partial', 'not_found', 'failed', 'cancelled'] as const) {
      assert.equal(isTerminalStatus(status), true, status);
    }
  });

  it('只有 success 与 partial 视为有可用结果', () => {
    assert.equal(hasUsableValue('success'), true);
    assert.equal(hasUsableValue('partial'), true);
    assert.equal(hasUsableValue('not_found'), false);
    assert.equal(hasUsableValue('failed'), false);
  });

  it('外部输入只接受声明的状态字符串', () => {
    for (const status of OUTCOME_STATUSES) assert.equal(isOutcomeStatus(status), true);
    assert.equal(isOutcomeStatus('done'), false);
    assert.equal(isOutcomeStatus(undefined), false);
  });
});

describe('错误分类', () => {
  it('区分可重试与应跳过来源的错误', () => {
    assert.deepEqual(pick(createProviderError({ status: 503, message: 'boom' })), {
      code: 'server_error',
      retryable: true,
      skipProviderForJob: false,
    });
    assert.deepEqual(pick(createProviderError({ status: 429, message: 'slow down' })), {
      code: 'rate_limited',
      retryable: false,
      skipProviderForJob: true,
    });
    assert.deepEqual(pick(createProviderError({ status: 403, message: 'forbidden' })), {
      code: 'access_denied',
      retryable: false,
      skipProviderForJob: true,
    });
  });

  it('身份不匹配不是可重试错误', () => {
    const error = createProviderError({ message: 'DOI 不匹配', identityMismatch: true });
    assert.equal(error.code, 'identity_mismatch');
    assert.equal(error.retryable, false);
    assert.equal(error.skipProviderForJob, false);
  });

  it('超时按消息识别，取消优先于状态码', () => {
    assert.equal(classifyErrorCode({ status: 504 }), 'network_timeout');
    assert.equal(classifyErrorCode({ message: 'Request timed out' }), 'network_timeout');
    assert.equal(classifyErrorCode({ status: 500, message: 'timeout', cancelled: true }), 'cancelled');
  });

  it('错误消息中的密钥被脱敏且长度受限', () => {
    const message = `请求失败 Authorization: Bearer abcdef123456789 api_key=sk-1234567890abcdef ${'x'.repeat(500)}`;
    const error = createProviderError({ status: 500, message });
    assert.equal(error.message.includes('abcdef123456789'), false);
    assert.equal(error.message.includes('sk-1234567890abcdef'), false);
    assert.ok(error.message.length <= 300);
    assert.equal(redactSecrets('token=supersecret12345'), 'token=[REDACTED]');
  });
});

describe('provenance', () => {
  it('拒绝无法解析的抓取时间', () => {
    assert.throws(() => createProvenance({ provider: 'x', fetchedAt: '2026' }), TypeError);
  });

  it('默认带上契约版本，缺失地址为 null', () => {
    const provenance = createProvenance({ provider: 'crossref', fetchedAt: '2026-01-02T03:04:05.000Z' });
    assert.equal(provenance.sourceUrl, null);
    assert.equal(provenance.schemaVersion, CONTRACTS_VERSION);
    assert.equal(provenance.method, null);
    assert.equal(isCompatibleSchemaVersion(provenance.schemaVersion), true);
  });
});

describe('ProviderResult 不变量', () => {
  const provenance = fixtureProvenance();

  it('success 与 partial 必须带值和来源，partial 必须带说明', () => {
    assert.equal(isValidProviderResult(succeeded({ ok: true }, provenance)), true);
    assert.equal(isValidProviderResult(partial({ ok: true }, provenance, '分页截断')), true);
    assert.throws(() => partial({ ok: true }, provenance, '   '), TypeError);
  });

  it('失败结果不得携带值，failed 必须带错误', () => {
    assert.equal(isValidProviderResult(notFound([], '来源未收录')), true);
    assert.equal(isValidProviderResult(failed(createProviderError({ status: 500, message: 'x' }))), true);
    const broken = { ...notFound<number>([]), value: 3 };
    assert.equal(isValidProviderResult(broken), false);
    const noError = { ...failed<number>(createProviderError({ message: 'x' })), error: null };
    assert.equal(isValidProviderResult(noError), false);
  });
});

describe('证据定位', () => {
  it('页码必须为正整数，未知定位改用章节或片段', () => {
    assert.equal(pageLocator(3).page, 3);
    assert.throws(() => pageLocator(0), RangeError);
    assert.equal(sectionLocator('Results').section, 'Results');
    assert.throws(() => sectionLocator('  '), RangeError);
  });

  it('引用片段超长时截断到 2000 字符', () => {
    const evidence = createEvidence('ev-1', 'fulltext', pageLocator(2), 'y'.repeat(3000));
    assert.equal(evidence.quote?.length, 2000);
  });
});

describe('身份与写入门槛', () => {
  it('仅题名匹配不得自动写入', () => {
    const identity = createWorkIdentity({ title: 'T', matchedBy: ['title_author_year'], matchConfidence: 0.5 });
    assert.equal(hasStrongIdentifier(identity), false);
    assert.equal(identityAllowsAutomaticWrite(identity), false);
  });

  it('强标识符但置信度不足时仍需人工复核', () => {
    const identity = createWorkIdentity({ doi: '10.1/x', matchedBy: ['doi'], matchConfidence: 0.7 });
    assert.equal(hasStrongIdentifier(identity), true);
    assert.equal(identityAllowsAutomaticWrite(identity), false);
  });

  it('跨设备唯一键使用 libraryId + itemKey', () => {
    assert.equal(itemRefKey({ libraryId: 3, itemKey: 'ABCD' }), '3/ABCD');
    assert.equal(itemRefKey(null), null);
  });
});

describe('摘要写入规则', () => {
  it('只填空值，且正文达到最低长度', () => {
    assert.equal(shouldWriteAbstract(null, 'a'.repeat(40)), true);
    assert.equal(shouldWriteAbstract('已有摘要', 'a'.repeat(100)), false);
    assert.equal(shouldWriteAbstract('', 'a'.repeat(39)), false);
  });
});

describe('指标标签', () => {
  it('标签同时带体系与年份，缺失值显示未知', () => {
    const metric: JournalMetric = {
      journal: fixtureIdentity().journal,
      system: 'cas_major',
      metricName: '中科院大类分区',
      metricYear: null,
      publishedVersion: null,
      subject: '材料科学',
      value: null,
      quartile: 'Q2',
      topJournal: null,
      provenance: fixtureProvenance({ provider: 'easyscholar' }),
      matchEvidence: { matchedBy: 'issn', confidence: 0.95, matchedValue: '1234-5678' },
      uncertain: false,
    };
    assert.equal(formatMetricLabel(metric), '中科院大类 材料科学 Q2（年份未知）');
    assert.equal(formatMetricValue(null), '未知');
    assert.equal(formatMetricValue(0), '0');
  });

  it('禁止跨来源相加被引计数', () => {
    assert.throws(() => forbidCrossSourceSum(), /不得相加/);
  });
});

describe('材料覆盖', () => {
  it('只有全文才算 fulltext，只有摘要标记 abstract_only', () => {
    const abstractOnly = createPaperMaterial({
      identity: fixtureIdentity(),
      abstractText: '摘要正文',
      locatedText: null,
      materialHash: 'b'.repeat(64),
    });
    assert.equal(materialCoverage(abstractOnly), 'abstract_only');
    assert.equal(abstractOnly.abstractOnly, true);

    const none = createPaperMaterial({
      identity: fixtureIdentity(),
      abstractText: null,
      locatedText: null,
      materialHash: 'c'.repeat(64),
    });
    assert.equal(materialCoverage(none), 'none');
  });
});

describe('简记校验', () => {
  const baseNote = (patch: Partial<AiNote> = {}): AiNote => ({
    oneLine: '一句话',
    problem: null,
    method: null,
    keyFindings: [],
    limitations: [],
    readingValue: null,
    unknownFields: [],
    evidenceRefs: [],
    abstractOnly: false,
    authorClaims: [],
    aiInterpretation: [],
    model: 'mock',
    promptVersion: '1',
    materialHash: 'd'.repeat(64),
    generatedAt: '2026-01-02T03:04:05.000Z',
    coverage: 'fulltext',
    schemaVersion: CONTRACTS_VERSION,
    ...patch,
  });

  it('拒绝输入之外的证据引用', () => {
    const issues = validateNote(baseNote({ evidenceRefs: ['ev-other'] }), ['ev-1']);
    assert.equal(issues.length, 1);
    assert.match(issues[0]?.reason ?? '', /不在输入材料中/);
  });

  it('仅摘要材料不得引用全文证据，且必须标出未知字段', () => {
    const issues = validateNote(
      baseNote({ abstractOnly: true, evidenceRefs: ['ev-1'], coverage: 'abstract_only' }),
      ['ev-1'],
      [],
    );
    assert.equal(issues.length, 2);
    assert.ok(issues.some((issue) => issue.field === 'unknownFields'));
  });

  it('自洽的简记没有校验问题', () => {
    assert.deepEqual(validateNote(baseNote({ evidenceRefs: ['ev-1'] }), ['ev-1']), []);
  });
});

describe('推荐模式与标签隔离', () => {
  it('草稿未引用模式必须导入草稿引用清单', () => {
    const request = {
      mode: 'not_cited_in_draft' as const,
      collection: null,
      includeSubcollections: false,
      seedItems: [],
      excludeItems: [],
      draftCitationKeys: null,
      budget: { depth: 1, maxCandidates: 10 },
    };
    assert.equal(canUseDraftMode(request), false);
    assert.equal(canUseDraftMode({ ...request, draftCitationKeys: ['10.1/x'] }), true);
  });

  it('插件写入的标签带命名空间前缀', () => {
    assert.equal(namespacedTag('方法'), `${PLUGIN_TAG_NAMESPACE}/方法`);
    assert.notEqual(PLUGIN_TAG_NAMESPACE, USER_TAG_NAMESPACE);
  });
});

function pick(error: ReturnType<typeof createProviderError>) {
  return { code: error.code, retryable: error.retryable, skipProviderForJob: error.skipProviderForJob };
}
