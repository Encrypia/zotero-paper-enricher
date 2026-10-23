import type { CitationEdge } from '../../contracts/citations.js';
import { resolveDisplayPreference, shouldAnnotateSource } from '../../contracts/settings.js';
import { groupEdgesByEndpoints } from './work-key.js';

export interface EdgeDisplaySelection {
  /** 按来源优先级取到的记录；同一条边所有来源都没有数据时为 null。 */
  edge: CitationEdge | null;
  /** 是否落在了非首选来源（需要标注来源）。 */
  isFallback: boolean;
  /** 需要标注时的来源 id；首选来源为 null。 */
  annotatedProvider: string | null;
  /** 该边所有来源的记录，保留多来源证据。 */
  sources: CitationEdge[];
}

/**
 * 展示规则：多来源同一条边时保留多条记录，展示取优先级最高的来源，
 * 只有落在非首选来源才标注。与设置里的顺序一致，模块不另写一套。
 */
export function resolveEdgeDisplay(
  edges: readonly CitationEdge[],
  orderedProviderIds: readonly string[],
): EdgeDisplaySelection {
  const hasValue = (providerId: string): boolean =>
    edges.some((edge) => edge.provenance.provider === providerId);
  const resolution = resolveDisplayPreference(orderedProviderIds, hasValue);
  if (resolution.selectedId === null) {
    return { edge: null, isFallback: false, annotatedProvider: null, sources: [...edges] };
  }
  const selected = edges.find((edge) => edge.provenance.provider === resolution.selectedId) ?? null;
  const isFallback = shouldAnnotateSource(resolution.selectedId, orderedProviderIds);
  return {
    edge: selected,
    isFallback,
    annotatedProvider: isFallback ? resolution.selectedId : null,
    sources: [...edges],
  };
}

/** 对整页边按逻辑边分组后逐个做展示选择；顺序沿用输入顺序。 */
export function resolvePageDisplay(
  edges: readonly CitationEdge[],
  orderedProviderIds: readonly string[],
): EdgeDisplaySelection[] {
  return groupEdgesByEndpoints(edges).map((group) => resolveEdgeDisplay(group, orderedProviderIds));
}
