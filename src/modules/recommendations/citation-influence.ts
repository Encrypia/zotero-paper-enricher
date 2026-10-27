import type { AnnualCitations } from '../../contracts/citations.js';

export const CUMULATIVE_CITATION_SHARE = 0.4;
export const RECENT_CITATION_SHARE = 0.6;
export const HIGH_CUMULATIVE_CITATIONS = 100;
export const HIGH_RECENT_ANNUAL_CITATIONS = 20;

/** 固定参考尺度，与每批候选数量无关；不冒充领域百分位。 */
export function citationScale(count: number | null, reference: number): number | null {
  if (count === null || !Number.isFinite(count) || count < 0) return null;
  return Math.min(1, Math.log1p(count) / Math.log1p(reference));
}

export function citationInfluence(total: number | null, annual: AnnualCitations | null | undefined, publicationYear: number | null, now: string) {
  const currentYear = new Date(now).getUTCFullYear();
  const years = [currentYear - 2, currentYear - 1];
  const missingData: string[] = [];
  const cumulative = citationScale(total, 1000);
  if (cumulative === null) missingData.push('累计引用未知（引用分中的40%缺失）');
  let recentAverage: number | null = null;
  if (!Number.isInteger(currentYear)) missingData.push('当前年份无效，近期引用未知');
  else if (publicationYear === null || publicationYear > years[0]!) missingData.push('发表年份未知或近期观察不足两个完整年份，近期引用未知');
  else if (!annual || annual.fromYear > years[0]! || annual.throughYear < years[1]! || annual.counts.some(row => !Number.isInteger(row.year) || !Number.isFinite(row.count) || row.count < 0) || new Set(annual.counts.map(row=>row.year)).size !== annual.counts.length) missingData.push('逐年引用缺失或未覆盖最近两个完整年份（引用分中的60%缺失）');
  else {
    recentAverage = years.reduce((sum,year)=>sum+(annual.counts.find(row=>row.year===year)?.count??0),0)/2;
  }
  const recent = citationScale(recentAverage, 100);
  const normalizedValue = cumulative === null && recent === null ? null : CUMULATIVE_CITATION_SHARE * (cumulative ?? 0) + RECENT_CITATION_SHARE * (recent ?? 0);
  return { normalizedValue, cumulative, recent, recentAverage, years, missingData,
    highCumulative: total !== null && Number.isFinite(total) && total >= HIGH_CUMULATIVE_CITATIONS,
    highRecent: recentAverage !== null && recentAverage >= HIGH_RECENT_ANNUAL_CITATIONS,
  };
}
