import type { JournalIdentity } from '../../../contracts/identity.js';
import type { Provenance } from '../../../contracts/provenance.js';
import { createProvenance } from '../../../contracts/provenance.js';
import { journalIdentityKey, matchJournal } from '../match.js';
import type { MetricsTable, TableSnapshotMetadata } from '../table.js';
import type { MetricDraft, MetricsLookupRequest, MetricsProvider, ProviderAvailability, ProviderLookupOutcome } from '../types.js';

/**
 * 本地指标表来源。
 *
 * 表体由调用方从插件数据目录读取后传入；prefs 只保存路径、导入时间与哈希。
 * 匹配只用 ISSN / ISSN-L / 刊名完全一致，同名不同刊与标识冲突一律拒绝。
 */
export interface LocalTableProviderOptions {
  table: MetricsTable;
  /** prefs 中的快照元数据，仅用于来源说明。 */
  snapshot?: TableSnapshotMetadata | null;
  providerId?: string;
  label?: string;
}

function journalOfRow(
  row: MetricsTable['rows'][number],
  request: MetricsLookupRequest,
): JournalIdentity {
  return {
    issn: row.issn,
    issnL: row.issnL,
    title: row.title ?? request.journal.title,
    aliases: [...row.aliases],
  };
}

function provenanceOf(
  providerId: string,
  snapshot: TableSnapshotMetadata | null | undefined,
  request: MetricsLookupRequest,
): Provenance {
  const fallback = request.ctx.now();
  const candidate = snapshot?.importedAt ?? fallback;
  const fetchedAt = Number.isFinite(Date.parse(candidate)) ? candidate : fallback;
  return createProvenance({
    provider: providerId,
    sourceUrl: null,
    fetchedAt,
    method: 'local_table',
    note: snapshot ? '本地指标表' : '本地指标表（未记录导入时间）',
  });
}

export function createLocalTableProvider(options: LocalTableProviderOptions): MetricsProvider {
  const providerId = options.providerId ?? 'local_table';
  const label = options.label ?? '本地指标表';
  const table = options.table;

  return {
    id: providerId,
    label,
    kind: 'builtin',
    availability(): ProviderAvailability {
      return { available: true, reason: null };
    },
    async lookup(request: MetricsLookupRequest): Promise<ProviderLookupOutcome> {
      if (request.ctx.signal.aborted) {
        return { status: 'skipped', drafts: [], error: null, note: '已取消，未查询本地表' };
      }
      const matched: {
        row: MetricsTable['rows'][number];
        evidence: MetricDraft['matchEvidence'];
        uncertain: boolean;
      }[] = [];
      const conflicts = new Set<string>();
      for (const row of table.rows) {
        const outcome = matchJournal(request.journal, row);
        if (outcome.kind === 'matched') {
          matched.push({ row, evidence: outcome.match.evidence, uncertain: outcome.match.uncertain });
        } else if (outcome.kind === 'conflict') {
          conflicts.add(outcome.reason);
        }
      }

      if (!matched.length) {
        const reasons: string[] = [];
        if (conflicts.size) reasons.push(`已拒绝不安全的匹配：${[...conflicts].join('；')}`);
        reasons.push(`${label}没有该期刊的记录`);
        return { status: 'empty', drafts: [], error: null, note: reasons.join('；') };
      }

      const identifierMatches = matched.filter(
        (item) => item.evidence.matchedBy === 'issn' || item.evidence.matchedBy === 'issn_l',
      );
      const chosen = identifierMatches.length ? identifierMatches : matched;

      if (!identifierMatches.length) {
        const groups = new Set(chosen.map((item) => journalIdentityKey(item.row)));
        if (groups.size > 1) {
          return {
            status: 'empty',
            drafts: [],
            error: null,
            note: `刊名匹配到 ${groups.size} 个不同期刊（ISSN 不同），已拒绝同名误配`,
          };
        }
      }

      const provenance = provenanceOf(providerId, options.snapshot, request);
      const drafts: MetricDraft[] = chosen.map((item) => ({
        journal: journalOfRow(item.row, request),
        system: item.row.system,
        metricName: item.row.metricName,
        metricYear: item.row.metricYear,
        publishedVersion: item.row.publishedVersion,
        subject: item.row.subject,
        value: item.row.value,
        quartile: item.row.quartile,
        provenance,
        matchEvidence: item.evidence,
        uncertain: item.uncertain || item.row.metricYear === null,
      }));

      const notes: string[] = [];
      if (table.issues.length) notes.push(`${table.issues.length} 行未通过格式校验，已忽略`);
      if (drafts.some((draft) => draft.metricYear === null)) {
        notes.push('存在年份未知的记录，未参与分区比较');
      }
      return { status: 'ok', drafts, error: null, note: notes.length ? notes.join('；') : null };
    },
  };
}
