import type { JobContext } from '../contracts/jobs.js';
import type { ServiceMap } from '../contracts/services.js';
import { citationRecord } from '../contracts/storage.js';
import type { LocalMaterialResult } from './material.js';
import type { RecommendSeedInput } from '../ui/dom/recommend-window.js';

/** Only cached metadata and keyword indices; no PDF text and no remote lookup. */
export async function recommendationSeeds(entries: readonly LocalMaterialResult[], services: ServiceMap, ctx: JobContext): Promise<RecommendSeedInput[]> {
  const result: RecommendSeedInput[] = [];
  let processed = 0;
  for (const entry of entries) {
    // 每个种子要读两份引文图 + 关键词索引；条目多时让出事件循环，别把界面卡死。
    if (++processed % 5 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0));
    const identity = entry.material?.identity ?? entry.identity;
    const read = async <T>(fn: () => Promise<T>): Promise<T | null> => { try { return await fn(); } catch { return null; } };
    const [references, citations, keywords] = await Promise.all([
      identity ? read(() => services.storage.readCitationGraph(identity, 'references', ctx)) : null,
      identity ? read(() => services.storage.readCitationGraph(identity, 'citations', ctx)) : null,
      services.storage.keywords ? read(() => services.storage.keywords!.readItemIndex(entry.item, ctx)) : null,
    ]);
    const index = keywords?.value;
    const terms = index ? [index.topics,index.methods,index.tasks,index.objects,index.datasets,index.metrics,index.conclusions].flat().map(term => term.term.normalize('NFKC').trim().toLowerCase()).filter(Boolean) : [];
    const keywordCount = keywords?.status === 'failed' ? null : new Set(terms).size;
    const sourceCount = citations?.value?.counts.find(c => c.count !== null && Number.isInteger(c.count) && c.count >= 0);
    result.push({ item: entry.item, identity: identity ?? null,
      citationEdges: [...(references?.value?.edges ?? []), ...(citations?.value?.edges ?? [])],
      citationSource: sourceCount?.provider ?? null, citationFetchedAt: sourceCount?.fetchedAt ?? null,
      label: entry.label ?? undefined, abstractCharacters: entry.abstractCharacters ?? (entry.material ? entry.material.abstractText?.trim().length ?? 0 : null),
      referencesCount: references?.value ? citationRecord(references.value).count : null,
      citationsCount: citations?.value ? citationRecord(citations.value).count : null,
      keywordCount, hasKeywords: Boolean(keywordCount), coverage: entry.material?.hasAbstract ? 'abstract_only' : 'none' });
  }
  return result;
}
