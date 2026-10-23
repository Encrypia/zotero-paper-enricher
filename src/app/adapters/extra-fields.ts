import type { JobContext } from '../../contracts/jobs.js';
import { notFound, succeeded, type ProviderResult } from '../../contracts/results.js';
import type { ExtraFieldStore as ContractExtraFieldStore, WriteOutcome } from '../../contracts/storage.js';
import type {
  ExtraFieldStore as NotesExtraFieldStore,
  ExtraFieldWriteRequest,
} from '../../modules/notes/index.js';

function parseLine(line: string): { key: string; value: string } | null {
  const separator = line.indexOf(':');
  if (separator <= 0) return null;
  const key = line.slice(0, separator).trim();
  if (!key) return null;
  return { key, value: line.slice(separator + 1).trim() };
}

/** 按行建立 `键 → 值` 映射，保持出现顺序；重复键取最后一次（与 storage 写入语义一致）。 */
function lineMap(text: string | null): Map<string, string> {
  const map = new Map<string, string>();
  for (const line of (text ?? '').split(/\r?\n/)) {
    const parsed = parseLine(line);
    if (parsed) map.set(parsed.key.toLowerCase(), parsed.value);
  }
  return map;
}

function localProvenance(ctx: JobContext, note: string) {
  return {
    provider: 'storage',
    sourceUrl: null,
    fetchedAt: ctx.now(),
    schemaVersion: '1.0.0',
    method: 'extra-diff',
    note,
  };
}

/**
 * 08（简记 remark）需要的 extra 通道适配器。
 *
 * 08 的 `ExtraFieldStore.writeExtra()` 接收“整段 extra 的新文本”，而契约 v1.1.2 的
 * `StorageService.extra.writeExtraLine()` 只写单行。这里做差量：只把发生变化的键行
 * 逐行交给 storage，避免整段覆盖（Linter 等插件会重排 extra，整段覆盖会丢内容）。
 *
 * 删除行不在本适配器能力内：remark 合并只会替换或新增一行；若调用方要求删除行，
 * 明确返回失败而不是静默丢失内容。
 */
export function createNotesExtraFieldStore(store: ContractExtraFieldStore): NotesExtraFieldStore {
  return {
    async readExtra(item, ctx) {
      const result = await store.readExtra(item, ctx);
      if (result.status === 'success' || result.status === 'partial') {
        return { ...result, value: result.value ?? null };
      }
      return { ...result, value: null };
    },

    async writeExtra(request: ExtraFieldWriteRequest, ctx) {
      const current = lineMap(request.expectedCurrentValue);
      const next = lineMap(request.value);
      const changed: Array<{ key: string; value: string }> = [];
      for (const [lowerKey, value] of next) {
        if ((current.get(lowerKey) ?? '') !== value) changed.push({ key: lowerKey, value });
      }
      const removed = [...current.keys()].filter((key) => !next.has(key));
      if (removed.length) {
        return notFound<WriteOutcome>([], `适配器不支持删除 extra 行：${removed.join('、')}`);
      }
      if (!changed.length) {
        const outcome: WriteOutcome = {
          status: 'skipped',
          writtenFields: [],
          reason: 'extra 内容未变化',
          conflictPreview: null,
          undoToken: null,
        };
        return succeeded(outcome, localProvenance(ctx, 'extra 无变化'));
      }
      let last: ProviderResult<WriteOutcome> | null = null;
      for (const change of changed) {
        last = await store.writeExtraLine(request.item, change.key, change.value, 'overwrite', ctx);
        if (last.status !== 'success' && last.status !== 'partial') return last;
      }
      return last as ProviderResult<WriteOutcome>;
    },
  };
}
