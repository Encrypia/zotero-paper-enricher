/**
 * 任务幂等台账。
 *
 * 只记录插件任务的状态，不写 Zotero 数据库。语义：
 * - 同一幂等键 + 同一指纹，且原任务未结束 → `duplicate`，不得重复入队；
 * - 原任务已结束 → `replay`，调用方可跳过重复工作；
 * - 同一幂等键但内容指纹不同 → `conflict`，必须人工处理。
 */

import { isJobFinished, type Job, type JobContext } from '../../contracts/jobs.js';
import type { StorageBackend } from './backend.js';
import { RECORD_SCHEMA_VERSION } from './backend.js';

export type JobLedgerOutcome = 'accepted' | 'duplicate' | 'replay' | 'conflict';

export interface JobLedgerResult {
  kind: JobLedgerOutcome;
  job: Job;
  existing: Job | null;
  reason: string | null;
}

export interface JobLedger {
  enqueue(job: Job, fingerprint: string, ctx: JobContext): Promise<JobLedgerResult>;
  update(job: Job, fingerprint: string, ctx: JobContext): Promise<void>;
  find(idempotencyKey: string): Promise<Job | null>;
  list(): Promise<Job[]>;
}

interface JobRecord {
  job: Job;
  fingerprint: string;
}

function asRecord(payload: unknown): JobRecord | null {
  if (!payload || typeof payload !== 'object') return null;
  const candidate = payload as Partial<JobRecord>;
  if (!candidate.job || typeof candidate.job.idempotencyKey !== 'string') return null;
  return { job: candidate.job, fingerprint: candidate.fingerprint ?? '' };
}

export function createJobLedger(backend: StorageBackend): JobLedger {
  const read = async (idempotencyKey: string): Promise<JobRecord | null> => {
    const record = await backend.getRecord('job', idempotencyKey);
    return record ? asRecord(record.payload) : null;
  };

  return {
    async enqueue(job, fingerprint, ctx) {
      const existing = await read(job.idempotencyKey);
      if (!existing) {
        await backend.putRecord({
          kind: 'job',
          key: job.idempotencyKey,
          schemaVersion: RECORD_SCHEMA_VERSION,
          payload: { job, fingerprint },
          updatedAt: ctx.now(),
        });
        return { kind: 'accepted', job, existing: null, reason: null };
      }
      if (existing.fingerprint !== fingerprint) {
        return {
          kind: 'conflict',
          job: existing.job,
          existing: existing.job,
          reason: `幂等键相同但内容不同：${job.idempotencyKey}`,
        };
      }
      if (!isJobFinished(existing.job)) {
        return {
          kind: 'duplicate',
          job: existing.job,
          existing: existing.job,
          reason: '相同幂等键的任务尚未结束，未重复入队',
        };
      }
      return { kind: 'replay', job: existing.job, existing: existing.job, reason: '相同幂等键的任务已完成' };
    },
    async update(job, fingerprint, ctx) {
      const existing = await read(job.idempotencyKey);
      if (existing && existing.fingerprint !== fingerprint) {
        throw new Error(`幂等键相同但内容不同，拒绝更新：${job.idempotencyKey}`);
      }
      await backend.putRecord({
        kind: 'job',
        key: job.idempotencyKey,
        schemaVersion: RECORD_SCHEMA_VERSION,
        payload: { job, fingerprint },
        updatedAt: ctx.now(),
      });
    },
    async find(idempotencyKey) {
      const existing = await read(idempotencyKey);
      return existing ? existing.job : null;
    },
    async list() {
      const records = await backend.listRecords('job');
      return records
        .map((record) => asRecord(record.payload)?.job ?? null)
        .filter((job): job is Job => job !== null);
    },
  };
}
