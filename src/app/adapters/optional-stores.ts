import { succeeded, notFound, failed, type ProviderResult } from '../../contracts/results.js';
import type { JournalMetric } from '../../contracts/metrics.js';
import type { ItemRef } from '../../contracts/identity.js';
import type { JobContext } from '../../contracts/jobs.js';
import type { RecommendationStatusFlag } from '../../contracts/recommendations.js';
import type {
  CollectionQueryStore,
  MetricsStore,
  RecommendationStateStore,
  StorageService,
  StoredMetricSet,
  WriteOutcome,
} from '../../contracts/storage.js';
import { createProviderError } from '../../contracts/errors.js';
import { createProvenance } from '../../contracts/provenance.js';
import type { StorageBackend } from '../../modules/storage/index.js';
import { createJournalCatalog } from '../journal-catalog.js';
import { readJsonPref, writeJsonPref, type PrefAccess } from './prefs.js';

const STATE_PREF_KEY = 'state.recommendations';

function provenanceOf(ctx: JobContext, note: string) {
  return createProvenance({
    provider: 'app',
    sourceUrl: null,
    fetchedAt: ctx.now(),
    schemaVersion: '1.0.0',
    method: 'prefs',
    note,
  });
}

function itemKeyOf(item: ItemRef): string {
  return `${item.libraryId}/${item.itemKey}`;
}

/**
 * 推荐状态（不感兴趣/已读/稍后读/已忽略）的持久化。
 *
 * 只保存“条目键 → 标记”，不含全文与密钥；放在 prefs 的单个 JSON 里，
 * 因为它属于界面状态而不是业务记录（`StorageBackend` 没有对应记录种类）。
 */
export function createPrefsRecommendationStateStore(prefs: PrefAccess): RecommendationStateStore {
  const readAll = (): Record<string, RecommendationStatusFlag[]> =>
    readJsonPref<Record<string, RecommendationStatusFlag[]>>(prefs, STATE_PREF_KEY, {});

  return {
    async readState(item, ctx) {
      const all = readAll();
      const flags = all[itemKeyOf(item)] ?? [];
      return succeeded([...flags], provenanceOf(ctx, '推荐状态来自 prefs'));
    },
    async writeState(item, flags, ctx) {
      const all = readAll();
      const key = itemKeyOf(item);
      if (flags.length) all[key] = [...flags];
      else delete all[key];
      writeJsonPref(prefs, STATE_PREF_KEY, all);
      const outcome: WriteOutcome = {
        status: 'written',
        writtenFields: [],
        reason: null,
        conflictPreview: null,
        undoToken: null,
      };
      return succeeded(outcome, provenanceOf(ctx, '推荐状态写入 prefs'));
    },
  };
}

/** `StorageService.metrics`：直接读 storage 落盘的 `metrics` 记录（只读）。 */
export function createBackendMetricsStore(backend: StorageBackend): MetricsStore {
  const catalog = createJournalCatalog({ backend });
  return {
    async readMetrics(journalKey, ctx) {
      const direct = await backend.getRecord('metrics', journalKey);
      if (direct && !Array.isArray((direct.payload as Partial<StoredMetricSet> | null)?.metrics)) return failed(createProviderError({ message: '已保存指标结构无效，未覆盖', provider: 'storage' }));
      const record = await catalog.read(journalKey);
      if (!record) return notFound<JournalMetric[]>([], '没有保存过该期刊的指标');
      const payload = record as Partial<StoredMetricSet> | null;
      if (!payload || !Array.isArray(payload.metrics)) {
        return failed<JournalMetric[]>(
          createProviderError({ message: '已保存的指标记录结构无法识别', provider: 'storage' }),
        );
      }
      return succeeded([...payload.metrics], provenanceOf(ctx, '已保存指标记录'));
    },
  };
}

export interface StorageStoreOverrides {
  collections?: CollectionQueryStore;
  recommendationState?: RecommendationStateStore;
  metrics?: MetricsStore;
}

/**
 * 给 storage 服务补上可选能力。
 *
 * 这些能力在契约里是“可选”，02 只实现了 `extra` / `keywords`；
 * 其余由 12 在 app 层注入，未提供时调用方按契约降级。
 * 返回新对象而不是就地修改，避免影响模块自己的实例。
 */
export function withStorageStores(
  storage: StorageService,
  overrides: StorageStoreOverrides,
): StorageService {
  const merged: StorageService = { ...storage };
  if (overrides.collections) merged.collections = overrides.collections;
  if (overrides.recommendationState) merged.recommendationState = overrides.recommendationState;
  if (overrides.metrics) merged.metrics = overrides.metrics;
  return merged;
}

/** 附件暂存未实现：显式返回 failed 而不是假装成功，调用方按契约降级为“不落库”。 */
export function unsupportedAttachments(): ProviderResult<WriteOutcome> {
  return failed<WriteOutcome>(
    createProviderError({ message: '本版本不写入附件（附件由 Zotero 管理）', provider: 'storage' }),
  );
}
