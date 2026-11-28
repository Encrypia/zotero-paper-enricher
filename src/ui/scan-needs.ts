import { columnEnabled, type ScannedItem, type FieldSelection, type ScanField } from './types.js';
import type { JournalMetric } from '../contracts/metrics.js';
import { missingJournalSystems } from '../contracts/journal-cache.js';

function knownText(value: string | null | undefined): boolean {
  return Boolean(value?.trim() && !/^(?:无|未知|unknown|n\/a|[-—–]+)$/i.test(value.trim()));
}

export function hasKnownQuartile(metrics: readonly JournalMetric[]): boolean {
  return metrics.some(metric => ['cas_major', 'cas_minor', 'jcr_quartile'].includes(metric.system) && knownText(metric.quartile));
}

/** Source pagination completion does not mean the original reference order is known. */
export function needsReferenceOrder(row: ScannedItem, fields: FieldSelection): boolean {
  return columnEnabled(fields, 'referenceOrder') && row.localFulltext
    && (row.stored.citationCounts.referenced ?? 0) > 0
    && row.stored.referenceOrderConfirmed === false;
}

export function missingInformation(row: ScannedItem, fields: FieldSelection): ScanField[] {
  if (row.unsupportedReason) return [];
  const missing: ScanField[] = [];
  if (fields.abstract && !row.existingAbstract?.trim()) missing.push('abstract');
  // 关键词已写过的条目（`pe/kw:` 标签）不再查询；失败/未找到的行保持不回查。
  if (columnEnabled(fields, 'keywords') && !row.existingKeywords.length && row.keywords.status === 'not_requested') missing.push('keywords');
  // 全文列不在这里查询来源：补全的全文只做本地检测（页数/可用性/匹配），
  // 需要下载时由用户右键「查找全文」，见 scan-controller 的全文检测步骤。
  if ((columnEnabled(fields, 'citing') && (row.stored.citationCounts.citing === null || row.stored.citationPending?.citing)) || (columnEnabled(fields, 'referenced') && (row.stored.citationCounts.referenced === null || row.stored.citationPending?.referenced)) || needsReferenceOrder(row,fields)) missing.push('citations');
  const affiliation = row.stored.affiliation;
  if ((columnEnabled(fields, 'institution') && !affiliation?.institutions.some(record => knownText(record.institutionName))) || (columnEnabled(fields, 'country') && !affiliation?.countries.some(knownText) && !affiliation?.institutions.some(record => knownText(record.countryCode) || knownText(record.countryName)))) missing.push('affiliation');
  if (fields.metrics && (missingJournalSystems(row.stored.metrics, fields.columns ? [...(columnEnabled(fields, 'impactFactor') ? ['jif' as const] : []), ...(columnEnabled(fields, 'quartile') ? ['cas_major' as const, 'cas_minor' as const, 'jcr_quartile' as const] : [])] : undefined).length || (fields.columns && columnEnabled(fields, 'top') && !row.stored.metrics.some(m => m.topJournal !== null)))) missing.push('metrics');
  return missing;
}
