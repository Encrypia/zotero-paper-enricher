import type { AiProviderConfig, AiStructuredRequest, AiStructuredResponse, AiStructuredResult } from '../../../src/contracts/ai.js';
import type { ErrorCode } from '../../../src/contracts/errors.js';
import { pageLocator } from '../../../src/contracts/evidence.js';
import type { ItemRef } from '../../../src/contracts/identity.js';
import type { JobContext } from '../../../src/contracts/jobs.js';
import { createMockJobContext, FIXTURE_TIME, fixtureMaterial, fixtureProvenance, type MockJobContext } from '../../../src/contracts/mocks/index.js';
import { createMockServices } from '../../../src/contracts/mocks/index.js';
import type { PaperMaterial } from '../../../src/contracts/material.js';
import type { AiNote, NoteVariant } from '../../../src/contracts/notes.js';
import { cancelled, failed, notFound, notRequested, succeeded } from '../../../src/contracts/results.js';
import type { AiService } from '../../../src/contracts/services.js';
import type { StorageService, StoredNoteSet, WriteOutcome } from '../../../src/contracts/storage.js';
import { CONTRACTS_VERSION } from '../../../src/contracts/version.js';
import { createLogger, createMemorySink } from '../../../src/core/logger.js';
import { createNotesService, type NotesServiceMethods } from '../../../src/modules/notes/index.js';
import type { ExtraFieldStore, NoteBuildRequest, NotesServiceOptions } from '../../../src/modules/notes/index.js';

export const ABSTRACT_TEXT =
  '本研究提出一种稀疏注意力方法，在三个基准数据集上评估，准确率提升 45.2%。';

export const FRAGMENT_TEXTS = [
  '本研究提出一种稀疏注意力方法，在三个基准数据集上评估，准确率提升 45.2%。',
  '方法：随机对照试验，纳入 1,200 名受试者，随访 12 个月。',
  '局限：样本集中在单一中心，外部效度有限。',
];

/** 同时有摘要与全文的材料；哈希可通过 patch 覆盖。 */
export function fulltextMaterial(patch: Partial<PaperMaterial> = {}): PaperMaterial {
  return fixtureMaterial({
    abstractText: ABSTRACT_TEXT,
    locatedText: {
      fragments: FRAGMENT_TEXTS.map((text, index) => ({
        fragmentId: `frag-${index + 1}`,
        text,
        locator: pageLocator(index + 1),
      })),
      characterCount: FRAGMENT_TEXTS.reduce((sum, text) => sum + text.length, 0),
      pageCount: FRAGMENT_TEXTS.length,
      ocrRequired: false,
      provenance: fixtureProvenance({ provider: 'mock_pdf' }),
    },
    materialHash: 'b'.repeat(64),
    ...patch,
  });
}

export function abstractOnlyMaterial(patch: Partial<PaperMaterial> = {}): PaperMaterial {
  return fixtureMaterial({ abstractText: ABSTRACT_TEXT, materialHash: 'a'.repeat(64), ...patch });
}

export const ITEM: ItemRef = { libraryId: 1, itemKey: 'AAAA1111' };

export type AiReply =
  | { kind: 'value'; raw: unknown }
  | { kind: 'not_requested' }
  | { kind: 'cancelled' }
  | { kind: 'failed'; code: ErrorCode; message: string };

export interface FakeAi {
  service: AiService;
  /** previewMaterials 收到的请求。 */
  previews: AiStructuredRequest[];
  /** generateStructured 收到的请求。 */
  generated: AiStructuredRequest[];
  /** v1.1.2：readConfig?.() 返回值；null 表示未配置。 */
  config: AiProviderConfig | null;
  enqueue(reply: AiReply): void;
  setDefault(reply: AiReply): void;
}

export function createFakeAi(): FakeAi {
  const previews: AiStructuredRequest[] = [];
  const generated: AiStructuredRequest[] = [];
  const queue: AiReply[] = [];
  let fallback: AiReply | null = null;
  let counter = 0;
  const fake: FakeAi = {
    service: {} as AiService,
    previews,
    generated,
    config: null,
    enqueue(reply) {
      queue.push(reply);
    },
    setDefault(reply) {
      fallback = reply;
    },
  };

  fake.service = {
    testConnection: async () => ({
      ok: true,
      capabilities: { structuredOutput: true, streaming: false, maxContextTokens: null },
      model: 'fake-model',
      latencyMs: null,
      error: null,
    }),
    readConfig: () => (fake.config ? { ...fake.config } : null),
    previewMaterials: async (request) => {
      previews.push(request);
      counter += 1;
      return {
        previewId: `ai-preview-${counter}`,
        materials: request.materials,
        totalCharacters: request.materials.reduce((sum, material) => sum + material.text.length, 0),
        estimatedInputTokens: 100,
        truncated: false,
        note: 'fake 预览，不发送请求',
      };
    },
    generateStructured: async <T>(request: AiStructuredRequest, _ctx: JobContext): Promise<AiStructuredResult<T>> => {
      generated.push(request);
      const reply = queue.shift() ?? fallback;
      if (!reply) return notRequested<AiStructuredResponse<T>>();
      switch (reply.kind) {
        case 'value':
          return succeeded<AiStructuredResponse<T>>(
            {
              value: reply.raw as T,
              usage: { inputTokens: 10, outputTokens: 20, estimatedCost: null, currency: null },
              model: 'fake-model',
              promptVersion: 'fake-ai-prompt',
              generatedAt: FIXTURE_TIME,
              cached: false,
            },
            fixtureProvenance({ provider: 'fake-ai' }),
          );
        case 'cancelled':
          return cancelled<AiStructuredResponse<T>>();
        case 'not_requested':
          return notRequested<AiStructuredResponse<T>>();
        case 'failed':
          return failed<AiStructuredResponse<T>>({
            code: reply.code,
            message: reply.message,
            retryable: false,
            skipProviderForJob: false,
            httpStatus: null,
            provider: 'fake-ai',
          });
      }
    },
  };

  return fake;
}

export interface FakeStorage {
  service: StorageService;
  notes: AiNote[];
  noteWrites: AiNote[];
  abstractWrites: number;
  noteStatus: WriteOutcome['status'];
}

function writeOutcome(status: WriteOutcome['status']): WriteOutcome {
  return {
    status,
    writtenFields: status === 'written' ? ['ai_note'] : [],
    reason: status === 'written' ? null : `mock ${status}`,
    conflictPreview: null,
    undoToken: status === 'written' ? 'undo-1' : null,
  };
}

/** 内存存储：模拟 02 的 writeNote 去重规则（model|promptVersion|materialHash）。 */
export function createFakeStorage(): FakeStorage {
  const notes: AiNote[] = [];
  const noteWrites: AiNote[] = [];
  const base = createMockServices().services.storage;
  const fake: FakeStorage = {
    service: base,
    notes,
    noteWrites,
    abstractWrites: 0,
    noteStatus: 'written',
  };

  const identityOf = (note: AiNote): string => `${note.model}|${note.promptVersion}|${note.materialHash}`;

  fake.service = {
    ...base,
    readNotes: async (item) =>
      notes.length === 0
        ? notFound<StoredNoteSet>([], '尚无 AI 简记')
        : succeeded<StoredNoteSet>(
          { item, variants: notes.map((note) => ({ ...note })), schemaVersion: CONTRACTS_VERSION },
          fixtureProvenance(),
        ),
    writeNote: async (_item, note) => {
      noteWrites.push({ ...note });
      if (fake.noteStatus !== 'written') return succeeded(writeOutcome(fake.noteStatus), fixtureProvenance());
      const index = notes.findIndex((stored) => identityOf(stored) === identityOf(note));
      if (index >= 0) {
        if (JSON.stringify(notes[index]) === JSON.stringify(note)) {
          return succeeded(writeOutcome('skipped'), fixtureProvenance());
        }
        notes[index] = { ...note };
      } else {
        notes.push({ ...note });
      }
      return succeeded(writeOutcome('written'), fixtureProvenance());
    },
    writeAbstract: async () => {
      fake.abstractWrites += 1;
      return succeeded(writeOutcome('written'), fixtureProvenance());
    },
  };

  return fake;
}

/** 读取返回 v1.1.2 的 NoteVariant 记录，用于验证 normalizeNoteVariants 路径。 */
export function createVariantNotesStorage(variants: readonly NoteVariant[]): StorageService {
  const base = createMockServices().services.storage;
  return {
    ...base,
    readNotes: async (item) =>
      variants.length === 0
        ? notFound<StoredNoteSet>([], '尚无 AI 简记')
        : succeeded<StoredNoteSet>(
          {
            item,
            variants: variants.map((variant) => ({ ...variant, note: { ...variant.note } })),
            schemaVersion: CONTRACTS_VERSION,
          },
          fixtureProvenance(),
        ),
  };
}

export interface FakeExtra {
  store: ExtraFieldStore;
  writes: string[];
  value: string | null;
}
export function createFakeExtra(initial: string | null = null): FakeExtra {
  const fake: FakeExtra = {
    writes: [],
    value: initial,
    store: {
      readExtra: async () => succeeded<string | null>(fake.value, fixtureProvenance()),
      writeExtra: async (request) => {
        fake.writes.push(request.value);
        fake.value = request.value;
        return succeeded<WriteOutcome>(writeOutcome('written'), fixtureProvenance());
      },
    },
  };
  return fake;
}

export interface Harness {
  ai: FakeAi;
  storage: FakeStorage;
  extra: FakeExtra;
  service: NotesServiceMethods;
  ctx: MockJobContext;
}

export function createHarness(options: Partial<NotesServiceOptions> = {}): Harness {
  const ai = createFakeAi();
  const storage = createFakeStorage();
  const extra = createFakeExtra();
  const service = createNotesService({
    ai: ai.service,
    storage: storage.service,
    extra: extra.store,
    ...options,
  });
  const sink = createMemorySink();
  const ctx = createMockJobContext({ logger: createLogger({ sink, scope: 'notes-test', level: 'debug' }) });
  return { ai, storage, extra, service, ctx };
}

/** 走一遍预览 → 生成，返回生成结果。 */
export async function previewAndGenerate(
  harness: Harness,
  request: NoteBuildRequest,
): Promise<{ preview: Awaited<ReturnType<NotesServiceMethods['previewNote']>>; result: Awaited<ReturnType<NotesServiceMethods['generateNote']>> }> {
  const preview = await harness.service.previewNote(request, harness.ctx);
  if (!preview.value) return { preview, result: await harness.service.generateNote(request, harness.ctx) };
  const result = await harness.service.generateNote(
    { ...request, previewId: preview.value.previewId },
    harness.ctx,
  );
  return { preview, result };
}

export function rawNote(patch: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    oneLine: '提出稀疏注意力方法，准确率提升 45.2%。',
    problem: '现有注意力方法计算开销大。',
    method: null,
    keyFindings: ['准确率提升 45.2%'],
    limitations: [],
    readingValue: '适合关注高效注意力的读者。',
    unknownFields: ['method', 'limitations'],
    evidenceRefs: ['abstract'],
    authorClaims: ['准确率提升 45.2%'],
    aiInterpretation: ['方法可能适合长文本场景。'],
    ...patch,
  };
}
