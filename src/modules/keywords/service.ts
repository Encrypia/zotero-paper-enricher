import type { ErrorCode, ProviderError } from '../../contracts/errors.js';
import { redactSecrets } from '../../contracts/errors.js';
import { collectionRefKey, itemRefKey, type CollectionRef, type ItemRef } from '../../contracts/identity.js';
import type { JobContext } from '../../contracts/jobs.js';
import {
  KEYWORD_SOURCES,
  createKeywordIndex,
  type EmbeddingProvider,
  type KeywordHit,
  type KeywordIndex,
  type KeywordQuery,
  type KeywordSource,
  type KeywordTerm,
} from '../../contracts/keywords.js';
import type { PaperMaterial } from '../../contracts/material.js';
import { createProvenance, type Provenance } from '../../contracts/provenance.js';
import {
  cancelled,
  failed,
  notFound,
  partial,
  succeeded,
  type ProviderResult,
} from '../../contracts/results.js';
import type { AiService } from '../../contracts/services.js';
import type { StorageService, WriteOutcome } from '../../contracts/storage.js';
import {
  aiCacheKey,
  buildKeywordAiRequest,
  parseKeywordAiValue,
  type AiKeywordTerm,
} from './ai.js';
import { createAliasTable } from './alias.js';
import { AUTHOR_EXTRA_FIELD, collectAuthorKeywords } from './author.js';
import { createMemoryKeywordIndexStore, isIndexStale } from './index-store.js';
import { createNewTermCollector } from './new-terms.js';
import { applyTagRemoval, indexContainsTag, tagMatchesEntry } from './removal.js';
import { enforceKeywordLimit, markDefaultSelection, selectReaderTags } from './review.js';
import { countTermMatches, detectLanguage, normalizeTerm } from './text.js';
import {
  KEYWORD_CATEGORIES,
  KEYWORDS_SCHEMA_VERSION,
  normalizeKeywordSettings,
  type AliasTable,
  type AliasTableInput,
  type AliasTableReport,
  type AuthorKeywordCollection,
  type AuthorKeywordInput,
  type CandidateRequest,
  type EmbeddingMaterial,
  type EmbeddingStatus,
  type KeywordCandidate,
  type KeywordCategory,
  type KeywordConfirmOutcome,
  type KeywordConfirmRequest,
  type KeywordIndexStore,
  type KeywordProposal,
  type KeywordProposalBatch,
  type KeywordRejection,
  type KeywordSettings,
  type KeywordsServiceMethods,
  type NewTermEntry,
  type StoredKeywordIndex,
  type TagRemovalOutcome,
  type TagRemovalPreview,
  type TagRemovalRollback,
  type TagRemovalSnapshot,
  type VocabularyEntry,
  type VocabularyStore,
} from './types.js';
import { createMemoryVocabularyStore, resolveCandidateTerm } from './vocabulary.js';

export interface KeywordsServiceDeps {
  /** 未注入或未启用时只用作者关键词。 */
  ai?: AiService | null;
  /** 写 Zotero 标签与剔除标签的唯一通道。 */
  storage?: StorageService | null;
  /** 向量检索扩展接口，默认不启用。 */
  embedding?: EmbeddingProvider | null;
  vocabulary?: VocabularyStore;
  indexStore?: KeywordIndexStore;
  /** 别名表来自 prefs，由调用方传入。 */
  aliases?: AliasTableInput;
  settings?: Partial<KeywordSettings>;
  taxonomyVersion?: string;
  /** 由集成层注入：读取条目的 extra / tags 作为作者关键词。 */
  authorKeywords?: (ref: ItemRef) => Promise<AuthorKeywordInput | null>;
  embeddingModel?: string;
}

function keywordError(code: ErrorCode, message: string): ProviderError {
  return {
    code,
    message: redactSecrets(message).slice(0, 300),
    retryable: false,
    skipProviderForJob: false,
    httpStatus: null,
    provider: 'keywords',
  };
}

function notRequestedWithNote<T>(note: string): ProviderResult<T> {
  return { status: 'not_requested', value: null, provenance: null, error: null, attempts: [], note };
}

function parseItemKey(value: string): ItemRef | null {
  const separator = value.indexOf('/');
  if (separator <= 0) return null;
  const libraryId = Number(value.slice(0, separator));
  const itemKey = value.slice(separator + 1);
  if (!Number.isInteger(libraryId) || !itemKey) return null;
  return { libraryId, itemKey };
}

function groupTerms(entries: readonly { term: KeywordTerm; category: KeywordCategory }[]): Record<KeywordCategory, KeywordTerm[]> {
  const groups: Record<KeywordCategory, KeywordTerm[]> = {
    topics: [],
    methods: [],
    tasks: [],
    objects: [],
    datasets: [],
    metrics: [],
    conclusions: [],
  };
  for (const entry of entries) groups[entry.category].push(entry.term);
  return groups;
}

function indexTerms(index: KeywordIndex): { category: KeywordCategory; term: KeywordTerm }[] {
  const result: { category: KeywordCategory; term: KeywordTerm }[] = [];
  for (const category of KEYWORD_CATEGORIES) {
    for (const term of index[category]) result.push({ category, term });
  }
  return result;
}

function cloneVocabulary(entries: readonly VocabularyEntry[]): VocabularyEntry[] {
  return entries.map((entry) => ({
    ...entry,
    categories: [...entry.categories],
    aliases: [...entry.aliases],
    sources: [...entry.sources],
  }));
}

function cloneIndexes(records: readonly StoredKeywordIndex[]): StoredKeywordIndex[] {
  return records.map((record) => ({
    ...record,
    identity: { ...record.identity, journal: { ...record.identity.journal, aliases: [...record.identity.journal.aliases] } },
    collections: [...record.collections],
    index: { ...record.index },
  }));
}

interface ComposeOptions {
  itemKey: string;
  at: string;
  author: AuthorKeywordInput | null;
  aiTerms: readonly AiKeywordTerm[];
  queueNewTerms: boolean;
  limit: number;
}

interface ComposeOutcome {
  candidates: KeywordCandidate[];
  paused: boolean;
  pauseReason: string | null;
  notes: string[];
  authorCount: number;
  modelCount: number;
  vocabularyHitCount: number;
}

/**
 * 关键词与结构化检索服务。
 *
 * 流程（没有统计抽取算法）：
 * 作者关键词 → 启用 AI 时由 AI 从摘要生成候选 → 归一（精确 + 别名表）→ 查词库
 * → 未命中的词进入新词确认清单 → 用户逐项确认后才写入。
 */
export function createKeywordsService(deps: KeywordsServiceDeps = {}): KeywordsServiceMethods {
  let settings = normalizeKeywordSettings(deps.settings);
  const vocabulary: VocabularyStore = deps.vocabulary ?? createMemoryVocabularyStore();
  const indexStore: KeywordIndexStore = deps.indexStore ?? createMemoryKeywordIndexStore();

  let aliasBuild = createAliasTable(deps.aliases ?? { entries: [] }, { maxEntries: settings.maxAliasEntries });
  let aliasTable: AliasTable = aliasBuild.table;
  let aliasReport: AliasTableReport = aliasBuild.report;

  let taxonomyVersion = deps.taxonomyVersion?.trim() || '1';
  let collector = createNewTermCollector({ capacity: settings.newTermCapacity });

  /** 会话内 AI 结果暂存：关闭界面不清空，重启进程才丢。 */
  const aiCache = new Map<string, AiKeywordTerm[]>();
  /** 待确认的候选；关闭界面时丢弃，不写入任何条目。 */
  const pending = new Map<string, KeywordProposal>();
  const authorRegistry = new Map<string, AuthorKeywordInput>();
  const collectionsByItem = new Map<string, string[]>();
  const snapshots = new Map<string, TagRemovalSnapshot>();

  function provenanceFor(ctx: JobContext, method: string, note: string | null = null): Provenance {
    return createProvenance({
      provider: 'keywords',
      fetchedAt: ctx.now(),
      schemaVersion: KEYWORDS_SCHEMA_VERSION,
      method,
      note,
    });
  }

  async function authorInputFor(
    ref: ItemRef,
    itemKey: string,
    explicit: AuthorKeywordInput | null,
  ): Promise<AuthorKeywordInput | null> {
    if (explicit) return explicit;
    const registered = authorRegistry.get(itemKey);
    if (registered) return registered;
    if (!deps.authorKeywords) return null;
    try {
      return await deps.authorKeywords(ref);
    } catch {
      return null;
    }
  }

  function composeCandidates(options: ComposeOptions): ComposeOutcome {
    const seeds: { term: string; origin: 'author' | 'model'; category: KeywordCategory; evidenceRefs: string[] }[] = [];
    const notes: string[] = [];

    if (options.author) {
      const collection = collectAuthorKeywords(options.author);
      for (const note of collection.notes) notes.push(note);
      for (let index = 0; index < collection.terms.length; index += 1) {
        const term = collection.terms[index];
        if (!term) continue;
        seeds.push({
          term,
          origin: 'author',
          category: 'topics',
          evidenceRefs: [collection.evidenceRefs[index] ?? `author:extra:${AUTHOR_EXTRA_FIELD}`],
        });
      }
    }

    for (const term of options.aiTerms) {
      seeds.push({ term: term.term, origin: 'model', category: term.category, evidenceRefs: [...term.evidenceRefs] });
    }

    const resolved: KeywordCandidate[] = [];
    const seen = new Set<string>();
    for (const seed of seeds) {
      const candidate = resolveCandidateTerm({
        term: seed.term,
        origin: seed.origin,
        category: seed.category,
        evidenceRefs: seed.evidenceRefs,
        vocabulary,
        aliases: aliasTable,
      });
      if (!candidate.normalized || seen.has(candidate.normalized)) continue;
      seen.add(candidate.normalized);
      resolved.push(candidate);
    }

    let paused = false;
    let pauseReason: string | null = null;
    if (options.queueNewTerms) {
      for (const candidate of resolved) {
        if (!candidate.isNew) continue;
        const result = collector.add({
          term: candidate.term,
          normalized: candidate.normalized,
          language: candidate.language,
          category: candidate.category,
          source: candidate.source,
          itemKey: options.itemKey,
          at: options.at,
        });
        if (result === 'full') {
          paused = true;
          pauseReason = `新词容器已满（${collector.capacity} 个），已暂停整批`;
          notes.push('新词容器已满，后续新词未进入确认清单');
          break;
        }
        candidate.queuedNewTerm = result === 'added' || result === 'existing';
      }
    }

    const candidates = markDefaultSelection(resolved, options.limit);
    return {
      candidates,
      paused,
      pauseReason,
      notes,
      authorCount: candidates.filter((candidate) => candidate.source === 'author').length,
      modelCount: candidates.filter((candidate) => candidate.source === 'model').length,
      vocabularyHitCount: candidates.filter(
        (candidate) => candidate.source === 'extracted' || candidate.source === 'alias',
      ).length,
    };
  }

  async function buildIndex(material: PaperMaterial, ctx: JobContext): Promise<ProviderResult<KeywordIndex>> {
    if (ctx.signal.aborted) return cancelled<KeywordIndex>();
    const ref = material.identity.item;
    const key = itemRefKey(ref);
    if (!ref || !key) return notFound<KeywordIndex>([], '缺少库内条目，无法建立关键词索引');

    const author = await authorInputFor(ref, key, null);
    const aiTerms = settings.aiEnabled ? aiCache.get(aiCacheKey(material)) ?? [] : [];
    const composed = composeCandidates({
      itemKey: key,
      at: ctx.now(),
      author,
      aiTerms,
      queueNewTerms: false,
      limit: settings.maxKeywordsPerItem,
    });

    if (composed.candidates.length === 0) {
      return notFound<KeywordIndex>(
        [],
        settings.aiEnabled
          ? '没有作者关键词，且本会话没有可复用的 AI 候选词'
          : 'AI 未启用，且条目没有作者关键词',
      );
    }

    const provenance = provenanceFor(
      ctx,
      author ? 'author+vocabulary' : 'vocabulary',
      aiTerms.length > 0 ? '包含本会话缓存的 AI 候选词' : null,
    );
    const limited = composed.candidates.slice(0, settings.maxKeywordsPerItem);
    const index = createKeywordIndex({
      ...groupTerms(limited.map((candidate) => ({ term: toKeywordTerm(candidate), category: candidate.category }))),
      schemaVersion: KEYWORDS_SCHEMA_VERSION,
      taxonomyVersion,
      builtAt: ctx.now(),
      materialHash: material.materialHash,
      provenance,
    });
    indexStore.put({
      itemKey: key,
      identity: material.identity,
      index,
      collections: collectionsByItem.get(key) ?? [],
    });
    return succeeded(index, provenance);
  }

  function toKeywordTerm(candidate: KeywordCandidate): KeywordTerm {
    return {
      term: candidate.term,
      normalized: candidate.normalized,
      language: candidate.language,
      source: candidate.source,
      evidenceRefs: [...candidate.evidenceRefs],
    };
  }

  async function proposeCandidates(
    request: CandidateRequest,
    ctx: JobContext,
  ): Promise<ProviderResult<KeywordProposalBatch>> {
    if (ctx.signal.aborted) return cancelled<KeywordProposalBatch>();
    const items = [...request.items];
    if (items.length === 0) return notFound<KeywordProposalBatch>([], '没有选中任何条目，未执行关键词生成');

    const proposals: KeywordProposal[] = [];
    const batchNotes: string[] = [];
    let paused = false;
    let pauseReason: string | null = null;
    let aiCalls = 0;
    let aiSkippedReason: string | null = null;

    for (const item of items) {
      if (ctx.signal.aborted) break;
      if (collector.isFull) {
        paused = true;
        pauseReason = `新词容器已满（${collector.capacity} 个），已暂停整批`;
        break;
      }
      const ref = item.material.identity.item;
      const key = itemRefKey(ref);
      if (!ref || !key) {
        batchNotes.push('已跳过没有库内条目的材料');
        continue;
      }
      if (item.collections && item.collections.length > 0) {
        collectionsByItem.set(
          key,
          item.collections.map((collection) => collectionRefKey(collection)).filter((value): value is string => Boolean(value)),
        );
      }

      const author = await authorInputFor(ref, key, item.author ?? null);
      const notes: string[] = [];
      let aiTerms: AiKeywordTerm[] = [];
      let aiUsed = false;
      let aiFromCache = false;

      if (settings.aiEnabled) {
        const cacheKey = aiCacheKey(item.material);
        const cached = aiCache.get(cacheKey);
        if (cached) {
          aiTerms = cached;
          aiFromCache = true;
          notes.push('复用本会话已生成的 AI 候选词');
        } else if (!deps.ai) {
          notes.push('AI 服务未注入，本次只用作者关键词');
        } else if (!item.material.abstractText?.trim() && !item.material.hasFulltext) {
          notes.push('没有摘要，未调用 AI');
        } else if (!request.aiConfirmation) {
          notes.push('缺少 AI 发送确认，本次只用作者关键词');
        } else {
          const aiRequest = buildKeywordAiRequest(item.material, request.aiConfirmation);
          if (!aiRequest) {
            notes.push('没有摘要，未调用 AI');
          } else {
            const result = await deps.ai.generateStructured<unknown>(aiRequest, ctx);
            aiUsed = true;
            aiCalls += 1;
            if ((result.status === 'success' || result.status === 'partial') && result.value) {
              aiTerms = parseKeywordAiValue(result.value.value, aiRequest.materials.map(material => material.materialId));
              aiCache.set(cacheKey, aiTerms);
            } else {
              notes.push(`AI 候选词生成失败（${result.status}），本次只用作者关键词`);
            }
          }
        }
      }

      const composed = composeCandidates({
        itemKey: key,
        at: ctx.now(),
        author,
        aiTerms,
        queueNewTerms: true,
        limit: settings.maxKeywordsPerItem,
      });
      for (const note of composed.notes) notes.push(note);

      const proposal: KeywordProposal = {
        itemKey: key,
        identity: item.material.identity,
        materialHash: item.material.materialHash,
        candidates: composed.candidates,
        authorCount: composed.authorCount,
        modelCount: composed.modelCount,
        vocabularyHitCount: composed.vocabularyHitCount,
        aiUsed,
        aiFromCache,
        notes,
      };
      pending.set(key, proposal);
      proposals.push(proposal);

      if (settings.aiEnabled && !aiUsed && !aiFromCache && aiSkippedReason === null) {
        aiSkippedReason = notes.find((note) => note.includes('AI')) ?? null;
      }

      if (composed.paused) {
        paused = true;
        pauseReason = composed.pauseReason;
        break;
      }
    }

    const batch: KeywordProposalBatch = {
      proposals,
      processed: proposals.length,
      total: items.length,
      paused,
      pauseReason,
      aiCalls,
      newTermCount: collector.size,
      newTermCapacity: collector.capacity,
    };
    const provenance = provenanceFor(ctx, settings.aiEnabled ? 'author+ai' : 'author', pauseReason);

    if (proposals.length === 0 && !paused) {
      return notFound<KeywordProposalBatch>([], batchNotes.join('；') || '没有可处理的条目');
    }
    if (paused) return partial(batch, provenance, pauseReason ?? '新词容器已满，已暂停整批');
    if (ctx.signal.aborted) return partial(batch, provenance, `任务已取消，仅返回已处理的 ${proposals.length} 篇`);
    if (batchNotes.length > 0) return partial(batch, provenance, batchNotes.join('；'));
    if (aiSkippedReason) return partial(batch, provenance, aiSkippedReason);
    return succeeded(batch, provenance);
  }

  async function confirmItem(
    request: KeywordConfirmRequest,
    ctx: JobContext,
  ): Promise<ProviderResult<KeywordConfirmOutcome>> {
    if (ctx.signal.aborted) return cancelled<KeywordConfirmOutcome>();
    const key = String(request.itemKey ?? '').trim();
    const ref = parseItemKey(key);
    if (!ref) return failed<KeywordConfirmOutcome>(keywordError('unsupported', `条目键无效：${key}`));

    const provenance = provenanceFor(ctx, 'confirm');
    const proposal = pending.get(key) ?? null;
    const rejections: KeywordRejection[] = [];
    const accepted: { term: KeywordTerm; category: KeywordCategory }[] = [];
    const seen = new Set<string>();

    for (const selection of request.selections ?? []) {
      const term = String(selection.term ?? '').trim();
      const rawNormalized = normalizeTerm(term);
      if (!rawNormalized) {
        rejections.push({ term, reason: '术语为空' });
        continue;
      }
      if (!KEYWORD_SOURCES.includes(selection.source as KeywordSource)) {
        rejections.push({ term, reason: `未知来源：${String(selection.source)}` });
        continue;
      }
      const canonical = aliasTable.resolve(rawNormalized)?.canonical ?? rawNormalized;
      const candidate =
        proposal?.candidates.find(
          (entry) =>
            entry.normalized === canonical ||
            entry.normalized === rawNormalized ||
            normalizeTerm(entry.term) === rawNormalized,
        ) ?? null;
      const normalized = candidate?.normalized ?? canonical;
      if (seen.has(normalized)) continue;
      const evidenceRefs = [
        ...new Set([...(selection.evidenceRefs ?? []), ...(candidate?.evidenceRefs ?? [])]),
      ].filter((entry) => Boolean(entry.trim()));
      if (evidenceRefs.length === 0 && selection.source !== 'model') {
        rejections.push({ term, reason: '缺少证据：只能标记为 AI 推断（model）' });
        continue;
      }
      seen.add(normalized);
      accepted.push({
        term: {
          term,
          normalized,
          language: selection.language ?? candidate?.language ?? detectLanguage(term),
          source: selection.source,
          evidenceRefs,
        },
        category: selection.category ?? candidate?.category ?? 'topics',
      });
    }

    if (accepted.length === 0) {
      return succeeded<KeywordConfirmOutcome>(
        {
          status: 'denied',
          itemKey: key,
          accepted: [],
          rejected: rejections,
          index: null,
          tagWrite: null,
          tagsRequested: [],
          note: rejections.length > 0 ? '所有候选项都被拒绝，未写入任何关键词' : '没有勾选任何关键词',
        },
        provenance,
      );
    }

    const enforcement = enforceKeywordLimit(
      accepted.map((entry) => entry.term),
      settings.maxKeywordsPerItem,
    );
    if (enforcement.accepted.length === 0) {
      return succeeded<KeywordConfirmOutcome>(
        {
          status: 'denied',
          itemKey: key,
          accepted: [],
          rejected: [...rejections, ...enforcement.rejected],
          index: null,
          tagWrite: null,
          tagsRequested: [],
          note: `超出每篇 ${settings.maxKeywordsPerItem} 个关键词上限，未写入任何关键词`,
        },
        provenance,
      );
    }

    const acceptedNormalized = new Set(enforcement.accepted.map((term) => term.normalized));
    const acceptedWithCategory = accepted.filter((entry) => acceptedNormalized.has(entry.term.normalized));
    const at = ctx.now();
    for (const entry of acceptedWithCategory) {
      vocabulary.upsert({
        normalized: entry.term.normalized,
        display: entry.term.term,
        language: entry.term.language,
        categories: [entry.category],
        aliases: [],
        sources: [entry.term.source],
        firstSeenAt: at,
        lastSeenAt: at,
        occurrences: 1,
      });
      collector.remove(entry.term.normalized);
    }

    const index = createKeywordIndex({
      ...groupTerms(acceptedWithCategory),
      schemaVersion: KEYWORDS_SCHEMA_VERSION,
      taxonomyVersion,
      builtAt: at,
      materialHash: proposal?.materialHash ?? '',
      provenance,
    });
    indexStore.put({
      itemKey: key,
      identity: proposal?.identity ?? {
        item: ref,
        doi: null,
        pmid: null,
        arxivId: null,
        openAlexId: null,
        semanticScholarId: null,
        journal: { issn: null, issnL: null, title: null, aliases: [] },
        title: null,
        authors: [],
        year: null,
        matchedBy: ['zotero_item'],
        matchConfidence: 1,
      },
      index,
      collections: collectionsByItem.get(key) ?? [],
    });
    pending.delete(key);

    let tagWrite: WriteOutcome | null = null;
    let tagsRequested: string[] = [];
    const notes: string[] = [];
    if (settings.writeZoteroTags) {
      if (!deps.storage) {
        notes.push('未注入 storage，未写入 Zotero 标签');
      } else {
        const checked = new Set(
          (request.zoteroTagTerms ?? enforcement.accepted.map((term) => term.term)).map((term) => normalizeTerm(term)),
        );
        const checkedTerms = enforcement.accepted.filter((term) => checked.has(normalizeTerm(term.term)));
        tagsRequested = selectReaderTags(checkedTerms, settings.readerTagCount);
        if (tagsRequested.length > 0) {
          const writeResult = await deps.storage.writeTags(ref, tagsRequested, ctx);
          tagWrite = writeResult.value ?? null;
          if (writeResult.status !== 'success' && writeResult.status !== 'partial') {
            notes.push('写 Zotero 标签失败，关键词索引已保留');
          }
        }
      }
    } else {
      notes.push('未启用写 Zotero 标签，仅更新插件索引');
    }

    const outcome: KeywordConfirmOutcome = {
      status: rejections.length > 0 ? 'partial' : 'written',
      itemKey: key,
      accepted: enforcement.accepted,
      rejected: rejections,
      index,
      tagWrite,
      tagsRequested,
      note: notes.length > 0 ? notes.join('；') : null,
    };
    if (outcome.status === 'partial') {
      return partial(outcome, provenance, `${rejections.length} 个候选项被拒绝，其余已写入`);
    }
    return succeeded(outcome, provenance);
  }

  function normalizeFilters(values: readonly string[] | undefined): string[] {
    const result: string[] = [];
    for (const value of values ?? []) {
      const normalized = aliasTable.resolve(value)?.canonical ?? normalizeTerm(value);
      if (normalized && !result.includes(normalized)) result.push(normalized);
    }
    return result;
  }

  function matchFilters(terms: readonly KeywordTerm[], filters: readonly string[]): KeywordTerm[] | null {
    if (filters.length === 0) return [];
    const matched = terms.filter((term) => filters.includes(term.normalized));
    return matched.length > 0 ? matched : null;
  }

  async function search(
    query: KeywordQuery,
    collection: CollectionRef | null,
    ctx: JobContext,
  ): Promise<ProviderResult<KeywordHit[]>> {
    if (ctx.signal.aborted) return cancelled<KeywordHit[]>();
    const topicFilters = normalizeFilters(query.topics);
    const methodFilters = normalizeFilters(query.methods);
    const datasetFilters = normalizeFilters(query.datasets);
    const textQuery = normalizeTerm(query.text ?? '');
    if (topicFilters.length === 0 && methodFilters.length === 0 && datasetFilters.length === 0 && !textQuery) {
      return notRequestedWithNote<KeywordHit[]>('未提供任何筛选条件');
    }

    const limit = Math.max(1, Math.trunc(query.limit) || 20);
    const collectionKey = collectionRefKey(collection);
    const scored: { hit: KeywordHit; score: number }[] = [];
    let staleCount = 0;

    for (const record of indexStore.all()) {
      if (isIndexStale(record, taxonomyVersion)) {
        staleCount += 1;
        continue;
      }
      if (collectionKey && !record.collections.includes(collectionKey)) continue;

      const matchedTopics = matchFilters(record.index.topics, topicFilters);
      const matchedMethods = matchFilters(record.index.methods, methodFilters);
      const matchedDatasets = matchFilters(record.index.datasets, datasetFilters);
      if (matchedTopics === null || matchedMethods === null || matchedDatasets === null) continue;

      const matched = new Set<string>();
      const evidenceRefs = new Set<string>();
      const reasons: string[] = [];
      const collect = (terms: readonly KeywordTerm[], label: string): void => {
        if (terms.length === 0) return;
        reasons.push(`${label}：${terms.map((term) => term.term).join('、')}`);
        for (const term of terms) {
          matched.add(term.term);
          for (const ref of term.evidenceRefs) evidenceRefs.add(ref);
        }
      };
      collect(matchedTopics, '主题');
      collect(matchedMethods, '方法');
      collect(matchedDatasets, '数据集');

      let textHits = 0;
      if (textQuery) {
        for (const entry of indexTerms(record.index)) {
          const count = countTermMatches(normalizeTerm(entry.term.term), textQuery);
          if (count === 0) continue;
          textHits += count;
          matched.add(entry.term.term);
          for (const ref of entry.term.evidenceRefs) evidenceRefs.add(ref);
        }
        if (textHits === 0) continue;
        reasons.push(`文本“${query.text ?? ''}”命中 ${textHits} 次`);
      }

      if (matched.size === 0) continue;
      scored.push({
        hit: {
          identity: record.identity,
          matchedTerms: [...matched],
          evidenceRefs: [...evidenceRefs],
          reason: reasons.join('；'),
        },
        score: matched.size + textHits,
      });
    }

    scored.sort(
      (a, b) =>
        b.score - a.score ||
        (a.hit.identity.item?.itemKey ?? '').localeCompare(b.hit.identity.item?.itemKey ?? ''),
    );
    const value = scored.slice(0, limit).map((entry) => entry.hit);
    const provenance = provenanceFor(ctx, 'structured-search', null);
    if (staleCount > 0) {
      return partial(value, provenance, `${staleCount} 条索引因归一表版本变化失效，已跳过；请重建索引`);
    }
    return succeeded(value, provenance);
  }

  async function previewTagRemoval(tag: string, ctx: JobContext): Promise<ProviderResult<TagRemovalPreview>> {
    if (ctx.signal.aborted) return cancelled<TagRemovalPreview>();
    const trimmed = String(tag ?? '').trim();
    if (!trimmed) return failed<TagRemovalPreview>(keywordError('unsupported', '标签名不能为空'));
    if (!deps.storage) return notRequestedWithNote<TagRemovalPreview>('未注入 storage，无法生成剔除计划');

    const planResult = await deps.storage.planTagRemoval(trimmed, ctx);
    if (!planResult.value || (planResult.status !== 'success' && planResult.status !== 'partial')) {
      return failed<TagRemovalPreview>(planResult.error ?? keywordError('unknown', '无法生成标签剔除计划'));
    }
    const plan = planResult.value;
    const affectedVocabulary = vocabulary.all().filter((entry) => tagMatchesEntry(plan.tag, entry));
    const affectedIndexItems = indexStore.all().filter((record) => indexContainsTag(record.index, plan.tag)).length;

    const preview: TagRemovalPreview = {
      tag: plan.tag,
      plan,
      vocabularyTerms: affectedVocabulary.map((entry) => entry.display),
      affectedIndexItems,
      requiresTypedConfirmation: true,
      includesUserTags: plan.includesUserTags,
      note: `将影响 ${plan.itemCount} 个条目、${plan.collectionCount} 个收藏夹${
        plan.includesUserTags ? '，其中包含用户标签' : ''
      }`,
    };
    return succeeded(preview, provenanceFor(ctx, 'tag-removal-preview', preview.note));
  }

  async function removeTag(
    preview: TagRemovalPreview,
    typedConfirmation: string,
    ctx: JobContext,
  ): Promise<ProviderResult<TagRemovalOutcome>> {
    if (ctx.signal.aborted) return cancelled<TagRemovalOutcome>();
    const provenance = provenanceFor(ctx, 'tag-removal');
    const typed = String(typedConfirmation ?? '').trim();
    if (typed !== preview.plan.tag.trim()) {
      return succeeded<TagRemovalOutcome>(
        {
          status: 'denied',
          tag: preview.plan.tag,
          snapshotId: null,
          storage: null,
          removedVocabularyTerms: [],
          updatedIndexItems: 0,
          note: '未输入完整标签名，已取消剔除',
        },
        provenance,
      );
    }
    if (!deps.storage) return notRequestedWithNote<TagRemovalOutcome>('未注入 storage，无法执行剔除');

    const snapshot: TagRemovalSnapshot = {
      snapshotId: `tag-removal-${ctx.now()}-${snapshots.size + 1}`,
      tag: preview.plan.tag,
      createdAt: ctx.now(),
      plan: preview.plan,
      vocabulary: cloneVocabulary(vocabulary.all()),
      indexes: cloneIndexes(indexStore.all()),
    };
    snapshots.set(snapshot.snapshotId, snapshot);

    const removal = await deps.storage.removeTag(preview.plan, typed, ctx);
    if (!removal.value || (removal.status !== 'success' && removal.status !== 'partial')) {
      return failed<TagRemovalOutcome>(removal.error ?? keywordError('unknown', 'storage 未返回剔除结果'));
    }
    if (removal.value.status !== 'written') {
      return succeeded<TagRemovalOutcome>(
        {
          status: 'failed',
          tag: preview.plan.tag,
          snapshotId: snapshot.snapshotId,
          storage: removal.value,
          removedVocabularyTerms: [],
          updatedIndexItems: 0,
          note: `storage 未执行剔除：${removal.value.reason ?? removal.value.status}`,
        },
        provenance,
      );
    }

    const applied = applyTagRemoval(vocabulary.all(), indexStore.all(), preview.plan.tag);
    vocabulary.replaceAll(applied.vocabulary);
    indexStore.replaceAll(applied.indexes);

    const outcome: TagRemovalOutcome = {
      status: 'removed',
      tag: preview.plan.tag,
      snapshotId: snapshot.snapshotId,
      storage: removal.value,
      removedVocabularyTerms: applied.removedVocabularyTerms,
      updatedIndexItems: applied.updatedIndexItems,
      note: ctx.signal.aborted
        ? '剔除已完成，但任务在收尾时被取消；可整体回滚'
        : '剔除完成；如需恢复请整体回滚',
    };
    return succeeded(outcome, provenance);
  }

  async function rollbackTagRemoval(
    snapshotId: string,
    ctx: JobContext,
  ): Promise<ProviderResult<TagRemovalRollback>> {
    if (ctx.signal.aborted) return cancelled<TagRemovalRollback>();
    const snapshot = snapshots.get(snapshotId);
    if (!snapshot) return notFound<TagRemovalRollback>([], `没有找到快照 ${snapshotId}`);

    vocabulary.replaceAll(cloneVocabulary(snapshot.vocabulary));
    indexStore.replaceAll(cloneIndexes(snapshot.indexes));
    let storageOutcome: WriteOutcome | null = null;
    if (deps.storage) {
      const undo = await deps.storage.undo(snapshot.plan.undoToken, ctx);
      storageOutcome = undo.value ?? null;
    }
    snapshots.delete(snapshotId);

    return succeeded<TagRemovalRollback>(
      {
        status: 'rolled_back',
        snapshotId,
        restoredVocabularyTerms: snapshot.vocabulary.length,
        restoredIndexItems: snapshot.indexes.length,
        storage: storageOutcome,
        note: '已恢复到剔除前的词库与索引',
      },
      provenanceFor(ctx, 'tag-removal-rollback'),
    );
  }

  return {
    buildIndex,
    search,
    getSettings(): KeywordSettings {
      return { ...settings };
    },
    configureSettings(patch: Partial<KeywordSettings>): KeywordSettings {
      settings = normalizeKeywordSettings({ ...settings, ...patch });
      collector = createNewTermCollector({ capacity: settings.newTermCapacity, initial: collector.entries() });
      aliasBuild = createAliasTable({ version: aliasTable.version, entries: aliasTable.entries() }, { maxEntries: settings.maxAliasEntries });
      aliasTable = aliasBuild.table;
      aliasReport = aliasBuild.report;
      return { ...settings };
    },
    setAliasTable(input: AliasTableInput): AliasTableReport {
      aliasBuild = createAliasTable(input, { maxEntries: settings.maxAliasEntries });
      aliasTable = aliasBuild.table;
      aliasReport = aliasBuild.report;
      return aliasReport;
    },
    aliasReport(): AliasTableReport {
      return aliasReport;
    },
    setTaxonomyVersion(version: string): void {
      taxonomyVersion = String(version ?? '').trim() || '1';
    },
    getTaxonomyVersion(): string {
      return taxonomyVersion;
    },
    collectAuthorKeywords(input: AuthorKeywordInput & { itemKey?: string | null }): AuthorKeywordCollection {
      const collection = collectAuthorKeywords({ extra: input.extra, tags: input.tags });
      if (input.itemKey) authorRegistry.set(input.itemKey, { extra: input.extra, tags: [...input.tags] });
      return collection;
    },
    registerCollections(itemKey: string, collections: readonly CollectionRef[]): void {
      collectionsByItem.set(
        itemKey,
        collections.map((collection) => collectionRefKey(collection)).filter((value): value is string => Boolean(value)),
      );
    },
    proposeCandidates,
    pendingProposals(): KeywordProposal[] {
      return [...pending.values()];
    },
    discardPending(): number {
      const count = pending.size;
      pending.clear();
      collector.clear();
      return count;
    },
    confirmItem,
    readerTags(terms: readonly KeywordTerm[], limit?: number | null): string[] {
      return selectReaderTags(terms, limit ?? settings.readerTagCount);
    },
    getIndex(ref: ItemRef): KeywordIndex | null {
      const key = itemRefKey(ref);
      if (!key) return null;
      return indexStore.get(key)?.index ?? null;
    },
    listIndexes(): StoredKeywordIndex[] {
      return indexStore.all();
    },
    vocabularySnapshot(): VocabularyEntry[] {
      return vocabulary.all();
    },
    newTerms(): NewTermEntry[] {
      return collector.entries();
    },
    previewTagRemoval,
    removeTag,
    rollbackTagRemoval,
    embeddingStatus(): EmbeddingStatus {
      return { configured: Boolean(deps.embedding), enabled: deps.embedding?.enabled === true };
    },
    async requestEmbeddings(
      materials: readonly EmbeddingMaterial[],
      allowUpload: boolean,
      ctx: JobContext,
    ): Promise<ProviderResult<number[][]>> {
      const provider = deps.embedding ?? null;
      if (!provider || !provider.enabled) {
        return notRequestedWithNote<number[][]>('未配置向量检索，未上传任何材料');
      }
      if (!allowUpload) return notRequestedWithNote<number[][]>('未获得上传授权，未上传任何材料');
      if (ctx.signal.aborted) return cancelled<number[][]>();
      return provider.embed(
        {
          model: deps.embeddingModel ?? provider.id,
          materials: materials.map((material) => ({ materialId: material.materialId, text: material.text })),
        },
        ctx,
      );
    },
  };
}
