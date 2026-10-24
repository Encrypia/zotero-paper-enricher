import type { AgentEnrichmentRequest } from '../../src/contracts/agent.js';

/** 14-agent 测试用的补缺请求构造器（只含标识，不含材料）。 */
export function startRequest(patch: Partial<AgentEnrichmentRequest> = {}): AgentEnrichmentRequest {
  return {
    requestId: patch.requestId ?? 'req-1',
    snapshotId: patch.snapshotId ?? null,
    items: patch.items === undefined ? [{ libraryId: 1, itemKey: 'BIB00001' }] : patch.items,
    fields: patch.fields ?? ['abstract'],
    strategy: 'fill_missing',
    dryRun: patch.dryRun ?? false,
  };
}

export const createAgentIdempotencyRequest = startRequest;
