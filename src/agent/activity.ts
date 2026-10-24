import type { AuditEvent, OperationRecord } from '../contracts/agent.js';
import type { JobLogger } from '../contracts/logging.js';
import { AgentAuditWriteError } from './errors.js';
import { randomId } from './ids.js';
import { redactAuditDetails, redactAuditSummary } from './redact.js';
import type { AgentActivityStore, AgentAuditEventInput, AgentAuditRecorder } from './types.js';

/**
 * 审计记录器。
 *
 * 唯一职责：把已脱敏的事件/变更事实交给注入的审计存储（与用户界面同一份数据）。
 * 写失败必须抛出 `AgentAuditWriteError`，由调用方决定"阻止新写入"还是"标记待核查"，
 * 不允许静默吞掉。
 */

export interface AuditRecorderOptions {
  store: AgentActivityStore;
  instanceId: string;
  logger: JobLogger;
  now?: () => string;
  eventIdFactory?: () => string;
  operationIdFactory?: () => string;
}

export function createAuditRecorder(options: AuditRecorderOptions): AgentAuditRecorder {
  const now = options.now ?? (() => new Date().toISOString());
  const eventId = options.eventIdFactory ?? (() => `audit-${randomId(16)}`);
  const operationId = options.operationIdFactory ?? (() => `op-${randomId(16)}`);

  return {
    async record(input: AgentAuditEventInput): Promise<AuditEvent> {
      const event: AuditEvent = {
        auditId: eventId(),
        at: now(),
        instanceId: options.instanceId,
        actor: input.actor,
        clientId: input.clientId,
        requestId: input.requestId,
        jobId: input.jobId,
        operationId: input.operationId,
        kind: input.kind,
        libraryId: input.libraryId,
        itemKey: input.itemKey,
        summary: redactAuditSummary(input.summary),
        details: redactAuditDetails(input.details),
      };
      try {
        await options.store.appendEvent(event);
      } catch (error) {
        options.logger.error('审计事件写入失败', { kind: event.kind, jobId: event.jobId });
        throw new AgentAuditWriteError('审计事件写入失败，已按配置处理', error);
      }
      return event;
    },

    async recordOperation(input): Promise<OperationRecord> {
      const operation: OperationRecord = {
        operationId: input.operationId ?? operationId(),
        at: input.at ?? now(),
        item: input.item,
        field: input.field,
        previousValueHash: input.previousValueHash,
        newValueHash: input.newValueHash,
        undoToken: input.undoToken,
        actor: input.actor,
        clientId: input.clientId,
        requestId: input.requestId,
        jobId: input.jobId,
      };
      try {
        await options.store.appendOperation(operation);
      } catch (error) {
        options.logger.error('变更记录写入失败', { jobId: operation.jobId, field: operation.field });
        throw new AgentAuditWriteError('变更记录写入失败，已按配置处理', error);
      }
      return operation;
    },
  };
}
