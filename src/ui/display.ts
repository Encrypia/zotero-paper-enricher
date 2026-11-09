import type { AffiliationRecord } from '../contracts/affiliation.js';
import {REFERENCE_ORDER_ICONS} from './reference-order.js';
import { MAX_AI_TAGS, termKey } from './terms.js';
import { formatCountryLabel, formatInstitutionLabel } from '../contracts/affiliation.js';
import type { AbstractCandidate } from '../contracts/abstract.js';
import type { CitationStatistics } from '../contracts/citations.js';
import type { FulltextCandidate } from '../contracts/fulltext.js';
import type { ItemAddStatus } from '../contracts/storage.js';
import type { WriteStatus } from '../contracts/storage.js';
import type { MaterialCoverage } from '../contracts/material.js';
import {
  DEFAULT_METRIC_TEMPLATE,
  formatMetricLabel,
  renderImpactFactor,
  renderMetricDisplay,
  renderTopBadge,
  topState,
  validateMetricTemplate,
  type JournalMetric,
} from '../contracts/metrics.js';
import type { AiNote } from '../contracts/notes.js';
import type { OutcomeStatus } from '../contracts/status.js';
import type { Provenance } from '../contracts/provenance.js';
import { describeError, UI_TEXT } from './messages.js';
import type { FieldState } from './types.js';

/**
 * 三态与来源展示。
 *
 * 硬性规则（与需求一致）：
 * - 未查询（not_requested）不渲染该字段；
 * - 已查询无数据按各模块规则显示 `—` 或 `?`；
 * - 真实零值显示 `0`，不得与缺失混淆；
 * - 失败显示脱敏后的错误文案，不显示堆栈。
 */
export type CellTone = 'unqueried' | 'running' | 'empty' | 'value' | 'partial' | 'failure';

export interface CellView {
  tone: CellTone;
  text: string;
  hint: string | null;
}

export interface StatusLike {
  status: OutcomeStatus;
  error: { code: string; message: string } | null;
  note: string | null;
}

export function isRenderable(cell: CellView): boolean {
  return cell.tone !== 'unqueried';
}

function unqueried(): CellView {
  return { tone: 'unqueried', text: '', hint: null };
}

function running(): CellView {
  return { tone: 'running', text: '查询中…', hint: null };
}

function failure(state: StatusLike): CellView {
  return {
    tone: 'failure',
    text: describeError(state.error as never),
    hint: null,
  };
}

/** 计数类字段：null=未知，0=真实零，两者必须显示不同。 */
export function renderCountCell(count: number | null, state: StatusLike, emptyHint: string): CellView {
  if (state.status === 'not_requested') return unqueried();
  if (state.status === 'running') return running();
  if (state.status === 'failed' || state.status === 'cancelled') return failure(state);
  if (state.status === 'not_found') return { tone: 'empty', text: '—', hint: state.note ?? emptyHint };
  if (count === null) return { tone: 'empty', text: '—', hint: '来源未给出数值' };
  return {
    tone: state.status === 'partial' ? 'partial' : 'value',
    text: String(count),
    hint: state.note,
  };
}

/** Top 期刊：🔥=是 / 空=否 / ?=未知；未查询整格不渲染。 */
export function renderTopCell(top: boolean | null, state: StatusLike): CellView {
  if (state.status === 'not_requested') return unqueried();
  if (state.status === 'running') return running();
  if (state.status === 'failed' || state.status === 'cancelled') return failure(state);
  if (state.status === 'not_found') return { tone: 'empty', text: '?', hint: '该体系未收录，Top 状态未知' };
  const state3 = topState({ topJournal: top } as unknown as JournalMetric);
  const badge = renderTopBadge(state3);
  if (state3 === 'yes') return { tone: 'value', text: badge, hint: 'Top 期刊' };
  if (state3 === 'no') return { tone: 'value', text: '', hint: '非 Top 期刊' };
  return { tone: 'empty', text: badge, hint: 'Top 状态未知' };
}

export interface MetricRenderOptions {
  template?: string | null;
  /** 仅在取值来自非首选来源时传入，用于标注来源。 */
  sourceLabel?: string | null;
}

function resolveTemplate(template: string | null | undefined): string {
  if (template && validateMetricTemplate(template).length === 0) return template;
  return DEFAULT_METRIC_TEMPLATE;
}

/** 分区显示：已查询但所有体系无数据时输出 `—，—，—`。 */
export function renderMetricsCell(
  metrics: readonly JournalMetric[] | null,
  state: StatusLike,
  options: MetricRenderOptions = {},
): CellView {
  if (state.status === 'not_requested') return unqueried();
  if (state.status === 'running') return running();
  if (state.status === 'failed' || state.status === 'cancelled') return failure(state);
  const template = resolveTemplate(options.template);
  const list = metrics ?? [];
  const text = renderMetricDisplay(list, template, { sourceLabel: options.sourceLabel ?? null });
  if (state.status === 'not_found') return { tone: 'empty', text, hint: state.note ?? UI_TEXT.emptyMetrics };
  if (!list.length) return { tone: 'empty', text, hint: UI_TEXT.emptyMetrics };
  return { tone: state.status === 'partial' ? 'partial' : 'value', text, hint: state.note };
}

export function latestMetric(metrics: readonly JournalMetric[], system: JournalMetric['system']): JournalMetric | null {
  const candidates = metrics.filter((metric) => metric.system === system);
  if (!candidates.length) return null;
  return candidates.reduce((best, current) => {
    const bestYear = best.metricYear ?? Number.NEGATIVE_INFINITY;
    const currentYear = current.metricYear ?? Number.NEGATIVE_INFINITY;
    return currentYear > bestYear ? current : best;
  });
}

/** IF 独立字段；未查询不渲染。 */
export function renderImpactFactorCell(
  metrics: readonly JournalMetric[] | null,
  state: StatusLike,
  emptySlot = '—',
): CellView {
  if (state.status === 'not_requested') return unqueried();
  if (state.status === 'running') return running();
  if (state.status === 'failed' || state.status === 'cancelled') return failure(state);
  const metric = latestMetric(metrics ?? [], 'jif');
  const text = renderImpactFactor(metric, emptySlot);
  return { tone: text === emptySlot ? 'empty' : 'value', text, hint: metric ? `JIF ${metric.metricYear ?? '年份未知'}` : null };
}

export function renderTopFromMetrics(metrics: readonly JournalMetric[] | null, state: StatusLike): CellView {
  if (state.status === 'not_requested') return unqueried();
  if (state.status === 'failed' || state.status === 'cancelled') return failure(state);
  if (state.status === 'not_found') return { tone: 'empty', text: '?', hint: '该体系未收录，Top 状态未知' };
  const metric = (metrics ?? []).find((item) => item.topJournal !== null) ?? null;
  return renderTopCell(metric ? metric.topJournal : null, state);
}

export function formatFetchedAt(iso: string | null): string {
  if (!iso) return '时间未知';
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '时间未知';
  const date = new Date(ms);
  const pad = (value: number): string => String(value).padStart(2, '0');
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())} ${pad(
    date.getUTCHours(),
  )}:${pad(date.getUTCMinutes())} UTC`;
}

/** `crossref · 2026-01-02 03:04 UTC`，未查询为 null。 */
export function renderProvenance(provenance: Provenance | null): string | null {
  if (!provenance) return null;
  return `${provenance.provider} · ${formatFetchedAt(provenance.fetchedAt)}`;
}

export function renderAbstractCell(state: FieldState<AbstractCandidate>, existingText: string | null): CellView {
  const existing = String(existingText ?? '').trim();
  if (existing) {
    return { tone: 'value', text: `已有 ${existing.length} 字`, hint: '保留现有摘要，不覆盖' };
  }
  if (state.status === 'not_requested') return unqueried();
  if (state.status === 'running') return running();
  if (state.status === 'failed' || state.status === 'cancelled') return failure(state);
  if (state.status === 'not_found' || !state.value) {
    return { tone: 'empty', text: UI_TEXT.emptyAbstract, hint: state.note };
  }
  const length = state.value.text.trim().length;
  const source = renderProvenance(state.value.provenance);
  if (state.value.needsReview) {
    return {
      tone: 'partial',
      text: `可补 ${length} 字`,
      hint: `需人工复核：${state.value.reviewReason ?? '来源匹配不确定'}`,
    };
  }
  return { tone: 'value', text: `可补 ${length} 字`, hint: source };
}

const FULLTEXT_SOURCE_TEXT: Readonly<Record<string, string>> = {
  local_attachment: '已有本地附件',
  resolver: '链接解析来源',
  publisher: '出版社页面',
  repository: '仓储版本',
  unknown: '来源未知',
};

export function renderFulltextCell(state: FieldState<FulltextCandidate>): CellView {
  if (state.status === 'not_requested') return unqueried();
  if (state.status === 'running') return running();
  if (state.status === 'failed' || state.status === 'cancelled') return failure(state);
  if (state.status === 'not_found' || !state.value) {
    return { tone: 'empty', text: UI_TEXT.emptyFulltext, hint: state.note };
  }
  const candidate = state.value;
  const sourceText = FULLTEXT_SOURCE_TEXT[candidate.source] ?? candidate.source;
  const pages = candidate.file?.pageCount ?? null;
  const details: string[] = [sourceText];
  if (pages !== null) details.push(`${pages} 页`);
  if (candidate.attachmentRecordOnly) details.push('仅有附件记录，本地文件缺失');
  if (candidate.ocrRequired) details.push('疑似扫描件，首版不做 OCR');
  return {
    tone: candidate.ocrRequired || candidate.attachmentRecordOnly ? 'partial' : 'value',
    text: candidate.ocrRequired ? '需要 OCR' : candidate.attachmentRecordOnly ? '仅有附件记录' : '已找到',
    hint: details.join(' · '),
  };
}

function countText(value: number | null): string {
  return value === null ? '—' : String(value);
}

export function renderCitationsCell(state: FieldState<{ statistics: CitationStatistics | null; cachedCiting: boolean; cachedReferenced: boolean }>): CellView {
  if (state.status === 'not_requested') return unqueried();
  if (state.status === 'running') return running();
  if (state.status === 'failed' || state.status === 'cancelled') return failure(state);
  const value = state.value;
  const stats = value?.statistics ?? null;
  if (state.status === 'not_found') {
    return { tone: 'empty', text: '—', hint: state.note ?? UI_TEXT.emptyCitations };
  }
  if (!stats) return { tone: 'empty', text: '—', hint: '来源未给出计数' };
  const cached =
    value && value.cachedCiting && value.cachedReferenced
      ? '引文图已缓存'
      : '未完整缓存，执行时抓取一跳';
  const text = `被引 ${countText(stats.citingWorks)} · 参考文献 ${countText(stats.referencedWorks)}`;
  return { tone: state.status === 'partial' ? 'partial' : 'value', text, hint: cached };
}

export interface MetricDetail {
  label: string;
  top: string;
  impactFactor: string;
  uncertain: boolean;
}

export function describeMetricDetail(metric: JournalMetric): MetricDetail {
  return {
    label: formatMetricLabel(metric),
    top: renderTopBadge(topState(metric)),
    impactFactor: renderImpactFactor(metric),
    uncertain: metric.uncertain,
  };
}

export interface TemplatePreview {
  ok: boolean;
  issues: string[];
  sample: string;
}

function sampleProvenance(): Provenance {
  return {
    provider: 'sample',
    sourceUrl: null,
    fetchedAt: '2026-01-02T00:00:00.000Z',
    schemaVersion: '1.1.0',
    method: null,
    note: null,
  };
}

function sampleMetrics(): JournalMetric[] {
  const journal = { issn: '1234-5678', issnL: null, title: '示例期刊', aliases: [] };
  const evidence = { matchedBy: 'issn' as const, confidence: 1, matchedValue: '1234-5678' };
  return [
    {
      journal,
      system: 'cas_major',
      metricName: '中科院大类分区',
      metricYear: 2025,
      publishedVersion: '2025',
      subject: '工程技术',
      value: null,
      quartile: '1区',
      topJournal: true,
      provenance: sampleProvenance(),
      matchEvidence: evidence,
      uncertain: false,
    },
    {
      journal,
      system: 'cas_minor',
      metricName: '中科院小类分区',
      metricYear: 2025,
      publishedVersion: '2025',
      subject: '遥感',
      value: null,
      quartile: '2区',
      topJournal: true,
      provenance: sampleProvenance(),
      matchEvidence: evidence,
      uncertain: false,
    },
    {
      journal,
      system: 'jcr_quartile',
      metricName: 'JCR 分区',
      metricYear: 2025,
      publishedVersion: 'JCR 2025',
      subject: null,
      value: null,
      quartile: 'Q1',
      topJournal: true,
      provenance: sampleProvenance(),
      matchEvidence: evidence,
      uncertain: false,
    },
  ];
}

/** 设置窗口的模板预览：模板不合法时不给出样例，只给中文问题清单。 */
export function previewMetricTemplate(template: string): TemplatePreview {
  const issues = validateMetricTemplate(template);
  if (issues.length) return { ok: false, issues, sample: '' };
  return { ok: true, issues: [], sample: renderMetricDisplay(sampleMetrics(), template) };
}

export function renderAffiliationLines(records: readonly AffiliationRecord[]): string[] {
  return records.map((record) => formatInstitutionLabel(record));
}

/** 国家列：机构记录里出现的国家，去重后按出现顺序显示。 */
export function renderCountryCell(records: readonly AffiliationRecord[], standalone: readonly string[] = []): CellView {
  if (!records.length && !standalone.length) return { tone: 'empty', text: '—', hint: '库里没有国家记录' };
  const countries = new Set<string>();
  for (const value of standalone) {
    const label = /^[a-z]{2}$/i.test(value) ? formatCountryLabel(value, null) : formatCountryLabel(null, value);
    if (label && label !== '未知') countries.add(label);
  }
  for (const record of records) {
    const label = formatCountryLabel(record.countryCode, record.countryName);
    if (label && label !== '未知') countries.add(label);
  }
  if (!countries.size) return { tone: 'empty', text: '未知', hint: '机构记录里没有国家' };
  return { tone: 'value', text: [...countries].join('、'), hint: null };
}

/** 机构列：只显示数量，完整列表放 hint。 */
export function renderInstitutionCell(records: readonly AffiliationRecord[]): CellView {
  if (!records.length) return { tone: 'empty', text: '无', hint: '库里没有机构记录' };
  const lines = renderAffiliationLines(records);
  return { tone: 'value', text: `${lines.length} 所`, hint: lines.join('\n') };
}

/**
 * 引用数量列：数字缺失时显示「无」，真实 0 显示 0。
 *
 * `pending` 表示这个方向还没抓完（例如来源暂停、限流、被取消）：数字后面加「+」，
 * 提示下次补全还会继续追加；不再在单元格下面写文字说明。
 * `imported` 已知且少于 `count` 时，提示里给出「已导入 X / 共 Y」，与进度条上的
 * `112/1124` 是同一组数。
 */
export function renderCitationCountCell(count: number | null, kind: 'citing' | 'referenced', pending = false, unordered = false, imported: number | null = null): CellView {
  if (count === null) return { tone: 'empty', text: '无', hint: null };
  const progress = imported !== null && count > 0 && imported < count ? `已导入 ${imported} / 共 ${count}` : null;
  return {
    tone: 'value',
    text: `${count}${kind==='referenced' && count>0 && unordered ? REFERENCE_ORDER_ICONS.unconfirmed : ''}${count>0 && pending ? '+' : ''}`,
    hint: [count>0&&pending?'DOI列表仍在续抓':null,progress,kind==='referenced'&&count>0&&unordered?`${REFERENCE_ORDER_ICONS.unconfirmed}：未按实际参考文献编号排序`:null].filter(Boolean).join('；')||null,
  };
}

/**
 * 分区列遵守同一模板；保留各体系原始分区值。
 *
 * `pending` 为 true 时在文字后加「+」：表示还有体系没查到，下次补全会继续补。
 */
export function renderQuartileCell(
  metrics: readonly JournalMetric[] | null,
  state: StatusLike,
  template?: string | null,
  pending = false,
): CellView {
  const cell = renderMetricsCell(metrics, state, { template });
  if (cell.tone === 'value' || cell.tone === 'partial') {
    const records = (metrics ?? []).filter(metric => ['cas_major','cas_minor','jcr_quartile'].includes(metric.system) && metric.quartile);
    return { ...cell, tone: !records.length ? 'empty' : records.some(metric => metric.uncertain) ? 'partial' : cell.tone,
      text: pending ? `${cell.text}+` : cell.text,
      hint: [cell.text, ...records.map(formatMetricLabel)].join('\n') };
  }
  if (pending && cell.tone === 'unqueried') return { ...cell, text: '—+' };
  return cell;
}

/** 简记列：没有简记时显示"无"，有则显示条数与开头。 */
export function renderNoteCell(count: number, snippet: string | null): CellView {
  if (count <= 0) return { tone: 'empty', text: '无', hint: '还没有 AI 简记' };
  return { tone: 'value', text: count > 1 ? `有（${count} 版）` : '有', hint: snippet };
}

/** 简记的完整文本（列表展开时显示）；空内容返回 null。 */
export function describeNoteText(note: AiNote | null | undefined): string | null {
  if (!note) return null;
  const parts: string[] = [];
  if (note.oneLine) parts.push(`一句话：${note.oneLine}`);
  if (note.problem) parts.push(`问题：${note.problem}`);
  if (note.method) parts.push(`方法：${note.method}`);
  if (note.keyFindings?.length) parts.push(`主要发现：${note.keyFindings.join('；')}`);
  if (note.limitations?.length) parts.push(`局限：${note.limitations.join('；')}`);
  if (note.readingValue) parts.push(`阅读价值：${note.readingValue}`);
  return parts.length ? parts.join('\n') : null;
}

/** AI 标签列只显示模型生成的术语，普通 Zotero 标签不属于此字段。 */
export function aiTagTerms(index: import('../contracts/keywords.js').KeywordIndex): string[] {
  const values = [index.topics, index.methods, index.tasks, index.objects, index.datasets, index.metrics, index.conclusions]
    .flat().filter(term => term.source === 'model').map(term => term.term.trim()).filter(Boolean);
  const unique = new Map<string, string>();
  for (const value of values) if (!unique.has(termKey(value))) unique.set(termKey(value), value);
  return [...unique.values()].slice(0, MAX_AI_TAGS);
}

/** 字数/页数这类计数列：0 也要显示，缺失显示「无」。 */
export function renderCountBriefCell(count: number | null, unit: string): CellView {
  if (count === null) return { tone: 'empty', text: '无', hint: `还没有${unit === '字' ? '摘要' : '全文'}` };
  return { tone: 'value', text: `${count} ${unit}`, hint: null };
}

/** 标签列：显示前若干个标签，完整列表放 hint。 */
export function renderKeywordsCell(keywords: readonly string[]): CellView {
  if (!keywords.length) return { tone: 'empty', text: '无', hint: '还没有关键词标签' };
  const head = keywords.slice(0, 3).join('、');
  const text = keywords.length > 3 ? `${head} 等 ${keywords.length} 个` : head;
  return { tone: 'value', text, hint: keywords.join('、') };
}

export const COVERAGE_TEXT: Readonly<Record<MaterialCoverage, string>> = {
  fulltext: '含全文',
  abstract_only: '仅摘要',
  none: '无可用材料',
};

export function renderCoverage(coverage: MaterialCoverage): string {
  return COVERAGE_TEXT[coverage];
}

const WRITE_STATUS_TEXT: Readonly<Record<WriteStatus, string>> = {
  written: '已写入',
  skipped: '跳过',
  conflict: '写入冲突',
  denied: '无权限',
  failed: '写入失败',
};

export function describeWriteStatus(status: WriteStatus): string {
  return WRITE_STATUS_TEXT[status];
}

const IMPORT_STATUS_TEXT: Readonly<Record<ItemAddStatus, string>> = {
  created: '已新建条目',
  linked_existing: '已加入收藏夹（条目已在库）',
  already_present: '已在收藏夹中',
  denied: '没有写入权限',
  failed: '导入失败',
};

export function describeImportStatus(status: ItemAddStatus): string {
  return IMPORT_STATUS_TEXT[status];
}

/** 长标题在表格中截断显示，完整标题通过 title 属性提供。 */
export function truncate(text: string, max = 80): string {
  const value = String(text ?? '');
  if (value.length <= max) return value;
  return `${value.slice(0, Math.max(0, max - 1))}…`;
}

export function formatYear(year: number | null): string {
  return year === null ? '年份未知' : String(year);
}
