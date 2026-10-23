import type {
  AiConnectionTest,
  AiStructuredRequest,
  AiStructuredResponse,
  AiStructuredResult,
  AiConfirmation,
} from '../../../src/contracts/ai.js';
import { createAiUsage } from '../../../src/contracts/ai.js';
import type { ItemRef } from '../../../src/contracts/identity.js';
import type { JobContext } from '../../../src/contracts/jobs.js';
import {
  FIXTURE_TIME,
  createMockJobContext,
  fixtureIdentity,
  fixtureItemRef,
  fixtureMaterial,
  fixtureProvenance,
  type MockJobContext,
} from '../../../src/contracts/mocks/index.js';
import type { PaperMaterial } from '../../../src/contracts/material.js';
import { createProvenance } from '../../../src/contracts/provenance.js';
import { failed, notRequested, succeeded } from '../../../src/contracts/results.js';
import type { AiService } from '../../../src/contracts/services.js';
import type { StorageService, TagRemovalPlan, WriteOutcome } from '../../../src/contracts/storage.js';

export function testProvenance() {
  return createProvenance({ provider: 'test', fetchedAt: FIXTURE_TIME });
}

export function createTestContext(): MockJobContext {
  return createMockJobContext();
}

export function testMaterial(
  patch: { itemKey?: string; title?: string; abstractText?: string | null; materialHash?: string } = {},
): PaperMaterial {
  const itemKey = patch.itemKey ?? 'ITEM0001';
  return fixtureMaterial({
    identity: fixtureIdentity({
      item: fixtureItemRef({ itemKey }),
      title: patch.title ?? `示例论文 ${itemKey}`,
    }),
    abstractText: patch.abstractText === undefined ? '示例摘要正文，用于离线关键词测试。' : patch.abstractText,
    materialHash: patch.materialHash ?? `${itemKey}${'0'.repeat(64)}`.slice(0, 64),
  });
}

export function testConfirmation(previewId = 'preview-1'): AiConfirmation {
  return { previewId, confirmedAt: FIXTURE_TIME };
}

export interface FakeAi {
  service: AiService;
  requests: AiStructuredRequest[];
  previews: AiStructuredRequest[];
}

export interface FakeAiOptions {
  /** 成功时返回的结构化值。 */
  terms?: unknown;
  status?: 'success' | 'failed' | 'not_requested';
  model?: string;
}

/** 注入式假 AI：记录请求，不发真实网络请求、不产生费用。 */
export function createFakeAi(options: FakeAiOptions = {}): FakeAi {
  const requests: AiStructuredRequest[] = [];
  const previews: AiStructuredRequest[] = [];
  let counter = 0;

  const service: AiService = {
    async testConnection(): Promise<AiConnectionTest> {
      return {
        ok: true,
        capabilities: { structuredOutput: true, streaming: false, maxContextTokens: null },
        model: options.model ?? 'fake-model',
        latencyMs: 1,
        error: null,
      };
    },
    async previewMaterials(request: AiStructuredRequest) {
      previews.push(request);
      counter += 1;
      return {
        previewId: `preview-${counter}`,
        materials: request.materials,
        totalCharacters: request.materials.reduce((sum, material) => sum + material.text.length, 0),
        estimatedInputTokens: null,
        truncated: false,
        note: 'fake 预览，不发送请求',
      };
    },
    async generateStructured<T>(request: AiStructuredRequest, _ctx: JobContext): Promise<AiStructuredResult<T>> {
      requests.push(request);
      if (options.status === 'failed') {
        return failed<AiStructuredResponse<T>>({
          code: 'invalid_response',
          message: 'fake 生成失败',
          retryable: false,
          skipProviderForJob: false,
          httpStatus: null,
          provider: 'fake-ai',
        });
      }
      if (options.status === 'not_requested') return notRequested<AiStructuredResponse<T>>();
      const response: AiStructuredResponse<T> = {
        value: (options.terms ?? { terms: [] }) as T,
        usage: createAiUsage(),
        model: options.model ?? 'fake-model',
        promptVersion: 'fake.v1',
        generatedAt: FIXTURE_TIME,
        cached: false,
      };
      return succeeded(response, testProvenance());
    },
  };

  return { service, requests, previews };
}

export interface TagWriteCall {
  item: ItemRef;
  tags: string[];
}

export interface RemovalCall {
  plan: TagRemovalPlan;
  typedConfirmation: string;
}

export interface FakeStorage {
  service: StorageService;
  tagWrites: TagWriteCall[];
  planCalls: string[];
  removalCalls: RemovalCall[];
  undoCalls: string[];
}

function writeOutcome(status: WriteOutcome['status'] = 'written'): WriteOutcome {
  return {
    status,
    writtenFields: status === 'written' ? ['tags'] : [],
    reason: status === 'written' ? null : 'fake 未写入',
    conflictPreview: null,
    undoToken: status === 'written' ? 'fake-undo-token' : null,
  };
}

/** 注入式假 storage：只记录调用，不接触 Zotero 与真实文库。 */
export function createFakeStorage(
  planPatch: Partial<TagRemovalPlan> = {},
  removeStatus: WriteOutcome['status'] = 'written',
): FakeStorage {
  const tagWrites: TagWriteCall[] = [];
  const planCalls: string[] = [];
  const removalCalls: RemovalCall[] = [];
  const undoCalls: string[] = [];

  const service = {
    async writeTags(item: ItemRef, tags: string[]): Promise<unknown> {
      tagWrites.push({ item, tags: [...tags] });
      return succeeded(writeOutcome(), testProvenance());
    },
    async planTagRemoval(tag: string): Promise<unknown> {
      planCalls.push(tag);
      const plan: TagRemovalPlan = {
        tag,
        scope: 'library',
        itemCount: 3,
        collectionCount: 2,
        sample: [fixtureItemRef({ itemKey: 'AAAA1111' }), fixtureItemRef({ itemKey: 'BBBB2222' })],
        includesUserTags: !tag.startsWith('pe/'),
        requiresTypedConfirmation: true,
        undoToken: 'plan-undo-token',
        ...planPatch,
      };
      return succeeded(plan, testProvenance());
    },
    async removeTag(plan: TagRemovalPlan, typedConfirmation: string): Promise<unknown> {
      removalCalls.push({ plan, typedConfirmation });
      return succeeded(writeOutcome(removeStatus), testProvenance());
    },
    async undo(undoToken: string): Promise<unknown> {
      undoCalls.push(undoToken);
      return succeeded(writeOutcome(), testProvenance());
    },
  } as unknown as StorageService;

  return { service, tagWrites, planCalls, removalCalls, undoCalls };
}

export interface SeededServiceOptions {
  aiEnabled?: boolean;
  maxKeywordsPerItem?: number;
  readerTagCount?: number;
  newTermCapacity?: number;
  writeZoteroTags?: boolean;
}

export { fixtureIdentity, fixtureItemRef, fixtureMaterial, fixtureProvenance, FIXTURE_TIME };
