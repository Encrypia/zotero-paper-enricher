import { MIN_ABSTRACT_CHARACTERS, shouldWriteAbstract } from '../contracts/abstract.js';
import type { ItemRef } from '../contracts/identity.js';
import type { FieldSelection, ScannedItem } from './types.js';
import { columnEnabled, itemKeyOf } from './types.js';
import { describeMetricDetail } from './display.js';

/**
 * 写入预览：把扫描结果翻译成“将要做哪些写入”，供用户在只读预览里核对。
 * 扫描本身不写库；执行阶段严格按本计划写入。
 */
export type PlannedWriteKind = 'abstract' | 'keywords' | 'citations' | 'metrics' | 'affiliation';

export interface PlannedWrite {
  kind: PlannedWriteKind;
  item: ItemRef;
  key: string;
  label: string;
  summary: string;
  requiresReview: boolean;
  reviewReason: string | null;
}

export interface SkippedWrite {
  kind: PlannedWriteKind;
  item: ItemRef;
  key: string;
  label: string;
  reason: string;
}

export interface WritePlan {
  writes: PlannedWrite[];
  skipped: SkippedWrite[];
  reviewKeys: string[];
}

export interface WritePlanOptions {
  fields: FieldSelection;
  /** 用户已逐条确认的复核项（条目键）。 */
  confirmedKeys?: ReadonlySet<string>;
}

function metricSummary(metrics: NonNullable<ScannedItem['metrics']['value']>): string {
  const systems = [...new Set(metrics.map((metric) => describeMetricDetail(metric).label))];
  const head = systems.slice(0, 3).join('、');
  const suffix = systems.length > 3 ? ` 等 ${systems.length} 项` : '';
  return `写入 ${metrics.length} 条指标：${head}${suffix}`;
}

export function planWrites(items: readonly ScannedItem[], options: WritePlanOptions): WritePlan {
  const writes: PlannedWrite[] = [];
  const skipped: SkippedWrite[] = [];
  const confirmed = options.confirmedKeys ?? new Set<string>();
  const columnOn = (column: 'keywords'): boolean => options.fields.columns?.[column] ?? true;

  for (const scanned of items) {
    if (scanned.unsupportedReason) continue;
    const key = itemKeyOf(scanned.item);
    const label = scanned.label;
    if (scanned.identity.status === 'failed') {
      skipped.push({ kind: 'abstract', item: scanned.item, key, label, reason: '身份解析失败，未规划任何写入' });
      continue;
    }

    if (options.fields.abstract) {
      if (scanned.existingAbstract && scanned.existingAbstract.trim()) {
        skipped.push({ kind: 'abstract', item: scanned.item, key, label, reason: '已有摘要，不覆盖' });
      } else if (scanned.abstract.status === 'failed') {
        skipped.push({ kind: 'abstract', item: scanned.item, key, label, reason: '摘要抓取失败' });
      } else if (scanned.abstract.status === 'cancelled') {
        skipped.push({ kind: 'abstract', item: scanned.item, key, label, reason: '摘要抓取已取消' });
      } else if (scanned.abstract.status === 'not_found') {
        skipped.push({ kind: 'abstract', item: scanned.item, key, label, reason: '未找到原文摘要' });
      } else if (scanned.abstract.value) {
        const candidate = scanned.abstract.value;
        if (!shouldWriteAbstract(scanned.existingAbstract, candidate.text)) {
          skipped.push({
            kind: 'abstract',
            item: scanned.item,
            key,
            label,
            reason: `候选摘要不足 ${MIN_ABSTRACT_CHARACTERS} 字`,
          });
        } else {
          const requiresReview = candidate.needsReview && !confirmed.has(key);
          writes.push({
            kind: 'abstract',
            item: scanned.item,
            key,
            label,
            summary: `写入原文摘要 ${candidate.text.trim().length} 字（${candidate.provenance.provider}）`,
            requiresReview,
            reviewReason: requiresReview ? (candidate.reviewReason ?? '来源匹配不确定') : null,
          });
        }
      }
    }

    if (options.fields.keywords !== false && columnOn('keywords') && scanned.keywords.status !== 'not_requested') {
      const found = scanned.keywords.value?.keywords ?? [];
      if (scanned.existingKeywords.length) {
        skipped.push({ kind: 'keywords', item: scanned.item, key, label, reason: '已有作者关键词标签，不覆盖' });
      } else if (scanned.keywords.status === 'failed') {
        skipped.push({ kind: 'keywords', item: scanned.item, key, label, reason: '关键词查询失败' });
      } else if (!found.length) {
        skipped.push({ kind: 'keywords', item: scanned.item, key, label, reason: '未找到作者关键词' });
      } else {
        writes.push({
          kind: 'keywords', item: scanned.item, key, label,
          summary: `写入 ${found.length} 个作者关键词标签：${found.slice(0, 3).join('、')}${found.length > 3 ? ' 等' : ''}`,
          requiresReview: false, reviewReason: null,
        });
      }
    }

    if (options.fields.citations) {
      const value = scanned.citations.value;
      /**
       * 只有「本轮确实有活要干」才规划引文写入。
       *
       * 之前用的是「两个方向都抓完了才跳过」，于是只勾了参考资料列、而另一方向还没抓完时，
       * 仍会规划一次引文写入；执行阶段按列筛选方向后一个方向都选中，直接返回 `cancelled`，
       * 这篇就被记成「已取消」，连后面的关键词/指标写入都变成「未执行」。
       * 这里改成按**已勾选的列**判断，和执行阶段的选择保持一致。
       */
      const cached = (column: 'citing' | 'referenced'): boolean =>
        column === 'citing' ? Boolean(value?.cachedCiting) : Boolean(value?.cachedReferenced);
      const needsDirection = (column: 'citing' | 'referenced'): boolean =>
        columnEnabled(options.fields, column) && !cached(column);
      // 参考文献总数已知但原文编号未确认：仍要读本地 PDF 排一次序（来源抓完 ≠ 排序完成）。
      const orderUnconfirmed = (columnEnabled(options.fields, 'referenced') || columnEnabled(options.fields, 'referenceOrder'))
        && Boolean(scanned.localFulltext)
        && (scanned.stored.citationCounts.referenced ?? 0) > 0
        && scanned.stored.referenceOrderConfirmed === false;
      const hasCitationWork = needsDirection('citing') || needsDirection('referenced') || orderUnconfirmed;
      if (scanned.citations.status === 'failed') {
        skipped.push({ kind: 'citations', item: scanned.item, key, label, reason: '引文查询失败' });
      } else if (!value) {
        skipped.push({ kind: 'citations', item: scanned.item, key, label, reason: '未获取引文数据' });
      } else if (!hasCitationWork) {
        skipped.push({ kind: 'citations', item: scanned.item, key, label, reason: '所选方向引文来源已抓完，无需重复抓取' });
      } else {
        const orderOnly = !needsDirection('citing') && !needsDirection('referenced') && orderUnconfirmed;
        writes.push({
          kind: 'citations',
          item: scanned.item,
          key,
          label,
          summary: orderOnly ? '读取本地 PDF，按原文编号排序参考文献' : '从已保存游标继续抓取所选引文方向，逐页保存',
          requiresReview: false,
          reviewReason: null,
        });
      }
    }

    if (options.fields.metrics) {
      const metrics = scanned.metrics.value;
      if (scanned.metricsFromCache && scanned.stored.metrics.length) {
        skipped.push({
          kind: 'metrics',
          item: scanned.item,
          key,
          label,
          reason: '指标来自本地期刊缓存，无需重复查询',
        });
      } else if (scanned.metrics.status === 'failed') {
        skipped.push({ kind: 'metrics', item: scanned.item, key, label, reason: '指标查询失败' });
      } else if (metrics && metrics.length) {
        writes.push({
          kind: 'metrics',
          item: scanned.item,
          key,
          label,
          summary: metricSummary(metrics),
          requiresReview: false,
          reviewReason: null,
        });
      } else if (scanned.metrics.status === 'not_found' || (metrics && metrics.length === 0)) {
        skipped.push({ kind: 'metrics', item: scanned.item, key, label, reason: '已查询，但没有指标数据' });
      }
    }
    if (options.fields.affiliation !== false && scanned.affiliation?.value && !scanned.stored.affiliation?.manualEdited) {
      writes.push({ kind: 'affiliation', item: scanned.item, key, label, summary: '补充缺失机构与国家', requiresReview: false, reviewReason: null });
    }
  }

  const reviewKeys = [...new Set(writes.filter((write) => write.requiresReview).map((write) => write.key))];
  return { writes, skipped, reviewKeys };
}

/** 预览行里的“计划”摘要，供表格最后一列显示。 */
export function describePlanForItem(plan: WritePlan, key: string): string {
  const planned = plan.writes.filter((write) => write.key === key);
  const skipped = plan.skipped.filter((write) => write.key === key);
  const parts = [
    ...planned.map((write) => `${write.requiresReview ? '待复核：' : ''}${write.summary}`),
    ...skipped.map((write) => `跳过：${write.reason}`),
  ];
  return parts.length ? parts.join('；') : '没有可执行的写入';
}
