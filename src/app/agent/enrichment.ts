import type { AgentEnrichmentField, WorkIdentity } from '../../contracts/index.js';
import { shouldWriteAbstract, createProviderError, CONTRACTS_VERSION } from '../../contracts/index.js';
import { mergeJournalMetrics } from '../../contracts/journal-cache.js';
import type { JobContext } from '../../contracts/jobs.js';
import type { JobLogger } from '../../contracts/logging.js';
import type { ProviderError } from '../../contracts/errors.js';
import type { OutcomeStatus } from '../../contracts/status.js';
import { isAborted } from '../../core/index.js';
import type { ServiceMap } from '../../contracts/services.js';
import { isUsableFulltext } from '../../modules/fulltext/index.js';
import type {
  AgentEnrichmentAttempt,
  AgentEnrichmentItemOutcome,
  AgentEnrichmentItemRequest,
  AgentEnrichmentOperation,
  AgentEnrichmentPort,
} from '../../agent/index.js';

export interface AgentEnrichmentPortOptions {
  services: ServiceMap;
  logger: JobLogger;
  now: () => string;
  /** 操作 id 前缀，便于与审计对照。 */
  operationIdPrefix?: string;
}

const SUPPORTED_FIELDS: readonly AgentEnrichmentField[] = ['abstract', 'fulltext', 'metrics'];

function combine(statuses: readonly OutcomeStatus[]): OutcomeStatus {
  if (!statuses.length) return 'not_requested';
  if (statuses.includes('failed')) {
    return statuses.some((status) => status === 'success' || status === 'partial') ? 'partial' : 'failed';
  }
  if (statuses.includes('partial')) return 'partial';
  if (statuses.includes('success')) return 'success';
  if (statuses.includes('cancelled')) return 'cancelled';
  if (statuses.includes('not_found')) return 'not_found';
  if (statuses.includes('running')) return 'running';
  return statuses[0] as OutcomeStatus;
}

/**
 * 补缺端口：唯一策略 `fill_missing`。
 *
 * 约束（13 的 HANDOFF §7.8）：
 * - 写入前重查当前值，只填空值，绝不覆盖；
 * - 需要人工复核的摘要（仅题名匹配）不自动写入，只返回说明；
 * - `operations` 只在真的写入后出现，带 `undoToken`，供 13 生成变更记录；
 * - 全文只报告来源，不下载附件（附件由 Zotero 管理）。
 */
export function createAgentEnrichmentPort(options: AgentEnrichmentPortOptions): AgentEnrichmentPort {
  const { services } = options;
  const prefix = options.operationIdPrefix ?? 'agent-op';
  let sequence = 0;
  const nextOperationId = (): string => {
    sequence += 1;
    return `${prefix}-${Date.now().toString(36)}-${String(sequence).padStart(4, '0')}`;
  };

  const pushAttempts = (target: AgentEnrichmentAttempt[], attempts: readonly {
    provider: string;
    status: OutcomeStatus;
    error: ProviderError | null;
    note?: string | null;
  }[]): void => {
    for (const attempt of attempts) {
      target.push({
        provider: attempt.provider,
        status: attempt.status,
        error: attempt.error,
        note: attempt.note ?? null,
      });
    }
  };

  return {
    supportedFields() {
      return [...SUPPORTED_FIELDS];
    },

    async enrichItem(request: AgentEnrichmentItemRequest, ctx: JobContext): Promise<AgentEnrichmentItemOutcome> {
      const attempts: AgentEnrichmentAttempt[] = [];
      const operations: AgentEnrichmentOperation[] = [];
      const errors: ProviderError[] = [];
      const notes: string[] = [];
      const statuses: OutcomeStatus[] = [];
      let provider: string | null = null;

      if (isAborted(ctx.signal)) {
        return { status: 'cancelled', provider: null, errors: [], note: '任务已取消', attempts, operations };
      }

      const identity = await services.identity.resolve(request.item, ctx);
      if (identity.status !== 'success' || !identity.value) {
        if (identity.error) errors.push(identity.error);
        return {
          status: 'failed',
          provider: null,
          errors,
          note: identity.note ?? '无法解析条目身份，未处理',
          attempts,
          operations,
        };
      }
      const work: WorkIdentity = identity.value;

      for (const field of request.fields) {
        if (isAborted(ctx.signal)) {
          statuses.push('cancelled');
          notes.push('任务已取消，后续字段未处理');
          break;
        }
        if (field === 'abstract') {
          const stored = await services.storage.readAbstract(request.item, ctx);
          const current = stored.value?.text ?? null;
          if (current && current.trim()) {
            statuses.push('success');
            notes.push('已有摘要，保留原值');
            continue;
          }
          const found = await services.abstract.findAbstract(work, ctx);
          pushAttempts(attempts, found.attempts);
          if (found.error) errors.push(found.error);
          const candidate = found.value;
          if (!candidate) {
            statuses.push(found.status);
            notes.push(found.note ?? '未找到原文摘要');
            continue;
          }
          provider = candidate.provenance.provider;
          if (found.status === 'cancelled') {
            statuses.push('cancelled');
            continue;
          }
          if (candidate.needsReview) {
            statuses.push('partial');
            notes.push(`摘要需人工复核，未自动写入：${candidate.reviewReason ?? '来源仅题名匹配'}`);
            continue;
          }
          if (!shouldWriteAbstract(current, candidate.text)) {
            statuses.push('not_found');
            notes.push('候选摘要为空或过短，未写入');
            continue;
          }
          const operationId = nextOperationId();
          const write = await services.storage.writeAbstract(
            {
              item: request.item,
              expectedCurrentValue: current,
              text: candidate.text,
              provenance: candidate.provenance,
              // 只填空值：不需要用户逐条确认；写入前 storage 会再次比对。
              userConfirmed: false,
              actor: 'agent',
              operationId,
            },
            ctx,
          );
          if (write.status !== 'success' || !write.value) {
            statuses.push('failed');
            if (write.error) errors.push(write.error);
            notes.push(write.note ?? write.error?.message ?? '摘要写入失败');
            continue;
          }
          const outcome = write.value;
          if (outcome.status === 'written') {
            statuses.push('success');
            notes.push('已写入原文摘要');
            operations.push({
              field: 'abstractNote',
              previousValue: current,
              newValue: candidate.text,
              undoToken: outcome.undoToken,
            });
          } else if (outcome.status === 'skipped') {
            statuses.push('success');
            notes.push(outcome.reason ?? '摘要写入被跳过');
          } else if (outcome.status === 'conflict') {
            statuses.push('partial');
            notes.push('写入前发现条目已被修改，未覆盖（可重试）');
          } else if (outcome.status === 'denied') {
            statuses.push('failed');
            notes.push(outcome.reason ?? '文库只读或权限不足');
          } else {
            statuses.push('failed');
            notes.push(outcome.reason ?? '摘要写入失败');
          }
          continue;
        }

        if (field === 'fulltext') {
          const found = await services.fulltext.findFulltext(work, ctx);
          pushAttempts(attempts, found.attempts);
          if (found.error) errors.push(found.error);
          const candidate = found.value;
          if (!candidate) {
            statuses.push(found.status);
            notes.push(found.note ?? '未找到可用全文');
            continue;
          }
          provider = candidate.provenance.provider;
          if (isUsableFulltext(found)) {
            statuses.push('success');
            notes.push('已有可用本地全文，无需处理');
          } else if (found.status === 'partial') {
            statuses.push('partial');
            notes.push(found.note ?? '全文结果不完整');
          } else {
            statuses.push('partial');
            notes.push('找到可用全文来源；附件由 Zotero 管理，未自动下载');
          }
          continue;
        }

        if (field === 'metrics') {
          // 指标依赖期刊身份：没有刊名/ISSN 时无法查询，如实跳过而不是猜。
          const journal = work.journal;
          if (!journal?.issn && !journal?.title) {
            statuses.push('not_found');
            notes.push('缺期刊身份（刊名/ISSN），无法查询期刊指标');
            continue;
          }
          const years = work.year === null ? [] : [work.year];
          const found = await services.metrics.lookupJournal(journal, years, ctx);
          pushAttempts(attempts, found.attempts);
          if (found.error) errors.push(found.error);
          const metrics = found.value ?? [];
          if (!metrics.length) {
            statuses.push(found.status === 'failed' ? 'failed' : 'not_found');
            notes.push(found.note ?? '未查到该刊的指标数据');
            continue;
          }
          const journalKey = journal.issn ?? journal.issnL ?? journal.title ?? '';
          const stored = await services.storage.metrics?.readMetrics(journalKey, ctx);
          const existing = mergeJournalMetrics(stored?.value ?? [], []);
          const merged = mergeJournalMetrics(existing, metrics);
          const written = await services.storage.writeMetrics(
            { journalKey, journal, metrics: merged, schemaVersion: CONTRACTS_VERSION },
            ctx,
          );
          if (!written.value) {
            statuses.push('failed');
            notes.push(written.error?.message ?? '指标写入没有返回结果');
            continue;
          }
          provider = 'metrics';
          statuses.push('success');
          notes.push(`已写入 ${journalKey} 的 ${metrics.length} 条指标`);
          continue;
        }

        statuses.push('not_requested');
        notes.push(`不支持的补缺字段：${String(field)}`);
      }

      return {
        status: combine(statuses),
        provider,
        errors,
        note: notes.length ? notes.join('；') : null,
        attempts,
        operations,
      };
    },
  };
}

/** 构造一条可展示的失败结果，避免各调用点重复拼装。 */
export function enrichmentFailure(message: string): AgentEnrichmentItemOutcome {
  return {
    status: 'failed',
    provider: null,
    errors: [createProviderError({ message, provider: 'agent' })],
    note: message,
    attempts: [],
    operations: [],
  };
}

export type { AgentEnrichmentPort, JobLogger };
