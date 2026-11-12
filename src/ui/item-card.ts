import type { AiNote } from '../contracts/notes.js';
import type { Recommendation } from '../contracts/recommendations.js';
import {
  renderAbstractCell,
  renderCitationsCell,
  renderFulltextCell,
  renderImpactFactorCell,
  renderKeywordsCell,
  renderMetricsCell,
  renderTopFromMetrics,
  type CellView,
} from './display.js';
import { describeError } from './messages.js';
import type { FieldState, ScannedItem } from './types.js';
import { itemKeyOf } from './types.js';

/**
 * 条目卡片模型（纯数据）。
 *
 * 决策：不做 Zotero 原生 item pane 侧栏，卡片只在插件窗口内使用；
 * 这里集中组装“原摘要 / 全文 / AI 简记 / 关键词 / 引用 / 指标 / 推荐”，
 * 便于窗口复用同一套三态渲染规则。
 */
export interface ItemCardSection {
  id: 'abstract' | 'fulltext' | 'note' | 'keywords' | 'citations' | 'metrics' | 'impactFactor' | 'top' | 'recommendations';
  title: string;
  cell: CellView;
}

export interface ItemCardModel {
  key: string;
  label: string;
  year: number | null;
  journalTitle: string | null;
  sections: ItemCardSection[];
}

export interface ItemCardInput {
  scanned: ScannedItem;
  note?: FieldState<AiNote> | null;
  recommendations?: FieldState<Recommendation[]> | null;
  metricTemplate?: string | null;
}

function noteCell(state: FieldState<AiNote>): CellView {
  if (state.status === 'not_requested') return { tone: 'unqueried', text: '', hint: null };
  if (state.status === 'failed' || state.status === 'cancelled') {
    return { tone: 'failure', text: describeError(state.error), hint: null };
  }
  if (state.status === 'not_found' || !state.value) {
    return { tone: 'empty', text: '未生成简记', hint: state.note };
  }
  const note = state.value;
  const hint = [
    note.abstractOnly ? '仅摘要材料' : '含全文材料',
    note.unknownFields.length ? `未知字段：${note.unknownFields.join('、')}` : '',
  ]
    .filter(Boolean)
    .join(' · ');
  return {
    tone: note.abstractOnly ? 'partial' : 'value',
    text: note.oneLine ?? '（简记没有一句话摘要）',
    hint: hint || null,
  };
}

/**
 * 作者关键词（来自 OpenAlex / Europe PMC）。
 *
 * 0.4.24 起只保留作者关键词：卡片直接用补全扫描到的结果，
 * 不再读 AI 关键词索引。
 */
function authorKeywordCell(state: FieldState<{ keywords: string[] }>): CellView {
  if (state.status === 'not_requested') return { tone: 'unqueried', text: '', hint: null };
  if (state.status === 'failed' || state.status === 'cancelled') {
    return { tone: 'failure', text: describeError(state.error), hint: null };
  }
  const terms = state.value?.keywords ?? [];
  const cell = renderKeywordsCell(terms);
  if (cell.tone === 'empty') return { ...cell, hint: state.note };
  return { ...cell, tone: state.status === 'partial' ? 'partial' : 'value', hint: state.note };
}

function recommendationCell(state: FieldState<Recommendation[]>): CellView {
  if (state.status === 'not_requested') return { tone: 'unqueried', text: '', hint: null };
  if (state.status === 'failed' || state.status === 'cancelled') {
    return { tone: 'failure', text: describeError(state.error), hint: null };
  }
  const items = state.value ?? [];
  if (!items.length) return { tone: 'empty', text: '暂无推荐', hint: state.note };
  const first = items[0];
  return {
    tone: state.status === 'partial' ? 'partial' : 'value',
    text: `${first?.work.title ?? '未命名候选'}（共 ${items.length} 条）`,
    hint: first?.reasons.map((reason) => reason.kind).join('、') ?? null,
  };
}

export function buildItemCard(input: ItemCardInput): ItemCardModel {
  const scanned = input.scanned;
  const metrics = scanned.metrics.value;
  return {
    key: itemKeyOf(scanned.item),
    label: scanned.label,
    year: scanned.year,
    journalTitle: scanned.journalTitle,
    sections: [
      { id: 'abstract', title: '原摘要', cell: renderAbstractCell(scanned.abstract, scanned.existingAbstract) },
      { id: 'fulltext', title: '全文', cell: renderFulltextCell(scanned.fulltext) },
      { id: 'note', title: 'AI 简记', cell: input.note ? noteCell(input.note) : { tone: 'unqueried', text: '', hint: null } },
      { id: 'keywords', title: '关键词', cell: authorKeywordCell(scanned.keywords) },
      { id: 'citations', title: '引用与被引', cell: renderCitationsCell(scanned.citations) },
      {
        id: 'metrics',
        title: '期刊指标',
        cell: renderMetricsCell(metrics, scanned.metrics, { template: input.metricTemplate ?? null }),
      },
      { id: 'impactFactor', title: '影响因子', cell: renderImpactFactorCell(metrics, scanned.metrics) },
      { id: 'top', title: 'Top 期刊', cell: renderTopFromMetrics(metrics, scanned.metrics) },
      {
        id: 'recommendations',
        title: '推荐',
        cell: input.recommendations
          ? recommendationCell(input.recommendations)
          : { tone: 'unqueried', text: '', hint: null },
      },
    ],
  };
}
