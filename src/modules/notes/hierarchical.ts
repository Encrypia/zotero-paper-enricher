import type { AiMaterialInput, AiStructuredRequest, AiStructuredResult, AiUsage } from '../../contracts/ai.js';
import type { JobContext } from '../../contracts/jobs.js';
import type { AiService } from '../../contracts/services.js';
import { validateNote } from '../../contracts/notes.js';
import { cancelled, failed, type ProviderAttempt } from '../../contracts/results.js';
import { createProviderError } from '../../contracts/errors.js';
import { evaluateNoteBudget, type ResolvedNoteMaterial } from './material.js';
import { NOTE_SCHEMA, NOTE_SYSTEM_PROMPT } from './prompt.js';
import { buildNoteFromDraft, findUnsupportedNumbers, readRawNote } from './validate.js';
import { NOTE_PROMPT_VERSION } from './types.js';

export interface HierarchicalBudget {
  contextLimitTokens: number | null;
  maxInputCharacters: number | null;
  maxOutputTokens: number;
}

/** 无模型上下文信息时采用保守预算，不把未知上限当作无限。 */
export function fulltextBudget(input: HierarchicalBudget): HierarchicalBudget {
  return { ...input, contextLimitTokens: input.contextLimitTokens ?? 16384,
    maxInputCharacters: input.contextLimitTokens === null ? Math.min(input.maxInputCharacters ?? 60000, 60000) : input.maxInputCharacters };
}

export function packNoteMaterials(materials: readonly AiMaterialInput[], budget: HierarchicalBudget): AiMaterialInput[][] {
  const groups: AiMaterialInput[][] = [];
  let current: AiMaterialInput[] = [];
  const fits = (items: AiMaterialInput[]) => evaluateNoteBudget({ ...budget, materials: items }).ok;
  for (const material of materials) {
    let remaining = material.text;
    while (remaining.length) {
      if (fits([...current, { ...material, text: remaining }])) {
        current.push({ ...material, text: remaining });
        remaining = '';
        continue;
      }
      if (current.length) { groups.push(current); current = []; continue; }
      let low = 0;
      let high = remaining.length;
      while (low < high) {
        const middle = Math.ceil((low + high) / 2);
        if (fits([{ ...material, text: remaining.slice(0, middle) }])) low = middle;
        else high = middle - 1;
      }
      if (low > 0 && low < remaining.length && /[\uD800-\uDBFF]/.test(remaining[low - 1]!)) low--;
      if (low === 0) throw new Error('上下文或单次字符上限不足以容纳一个文本片段及输出预留');
      groups.push([{ ...material, text: remaining.slice(0, low) }]);
      remaining = remaining.slice(low);
    }
  }
  if (current.length) groups.push(current);
  return groups;
}

/** 中间结果仅留内存；每次请求都有自己的材料预检/确认，全部成功后才返回整篇结果供写入。 */
export async function summarizeHierarchically(
  resolved: ResolvedNoteMaterial,
  options: HierarchicalBudget & { ai: AiService },
  ctx: JobContext,
): Promise<AiStructuredResult<unknown>> {
  const budget = fulltextBudget(options);
  const attempts: ProviderAttempt[] = [];
  const usages: AiUsage[] = [];
  type Node = { material: AiMaterialInput; evidenceIds: string[]; corpus: string };
  let requestCounter = 0;
  async function call(materials: AiMaterialInput[], evidenceIds: string[], corpus: string, merge: boolean): Promise<AiStructuredResult<unknown>> {
    if (ctx.signal.aborted) return cancelled(attempts);
    requestCounter++;
    ctx.reportProgress({ currentLabel: merge ? `正在合并整篇总结（第 ${requestCounter} 次请求）` : `正在分段总结（第 ${requestCounter} 段）` });
    const request: AiStructuredRequest = {
      task: 'notes', systemPrompt: NOTE_SYSTEM_PROMPT + (merge
        ? '\n当前材料是已校验的分段简记。合并为整篇简记，保留来源 evidenceRefs 中的原始证据 id，不把分段摘要当作额外原文，不补充新事实。'
        : '\n当前仅为整篇论文的一个片段，只总结本段，不声称覆盖整篇；保留输入原始证据 id。'),
      materials, schemaName: merge ? 'note_merge' : 'note_segment', schema: NOTE_SCHEMA,
      maxOutputTokens: options.maxOutputTokens, maxInputCharacters: budget.maxInputCharacters,
      cacheKey: null, confirmation: null,
    };
    const preview = await options.ai.previewMaterials(request, ctx);
    if (ctx.signal.aborted) return cancelled(attempts);
    request.confirmation = { previewId: preview.previewId, confirmedAt: ctx.now() };
    const result = await options.ai.generateStructured<unknown>(request, ctx);
    attempts.push(...result.attempts);
    if (!result.value) return { ...result, attempts: [...attempts] };
    const draft = readRawNote(result.value.value);
    const note = buildNoteFromDraft(draft, { model: result.value.model, promptVersion: NOTE_PROMPT_VERSION,
      materialHash: resolved.materialHash, generatedAt: ctx.now(), coverage: 'fulltext', abstractOnly: false });
    const issues = [...validateNote(note, evidenceIds, []), ...findUnsupportedNumbers(note, corpus)];
    if (issues.length) return failed(createProviderError({ provider: 'notes', message: '分段或合并结果包含无效证据/无来源数值，未保存整篇总结' }), [...attempts]);
    usages.push(result.value.usage);
    return { ...result, attempts: [...attempts], value: { ...result.value, value: draft } };
  }
  try {
    const groups = packNoteMaterials(resolved.materials, budget);
    let nodes: Node[] = [];
    let last: AiStructuredResult<unknown> | null = null;
    for (const group of groups) {
      if (ctx.signal.aborted) return cancelled(attempts);
      const ids = [...new Set(group.map(material => material.materialId))];
      const corpus = group.map(material => material.text).join('\n');
      last = await call(group, ids, corpus, false);
      if (!last.value) return last;
      nodes.push({ material: { materialId: ids[0]!, kind: 'fulltext', text: JSON.stringify(last.value.value) }, evidenceIds: ids, corpus });
    }
    while (nodes.length > 1) {
      if (ctx.signal.aborted) return cancelled(attempts);
      // 中间简记按完整节点合并，不能切断 JSON 或遗漏任何来源节点。
      const batches: Node[][] = [];
      let batch: Node[] = [];
      for (const node of nodes) {
        if (!evaluateNoteBudget({ ...budget, materials: [...batch, node].map(value => value.material) }).ok) {
          if (!batch.length) throw new Error('单段简记超过合并上下文；请提高模型上下文或单次输入上限');
          batches.push(batch); batch = [];
        }
        batch.push(node);
      }
      if (batch.length) batches.push(batch);
      if (batches.length >= nodes.length) throw new Error('当前上下文不足以合并两个分段简记；未保存不完整总结');
      const next: Node[] = [];
      for (const values of batches) {
        const ids = [...new Set(values.flatMap(node => node.evidenceIds))];
        const corpus = values.map(node => node.corpus).join('\n');
        last = await call(values.map(node => node.material), ids, corpus, true);
        if (!last.value) return last;
        next.push({ material: { materialId: ids[0]!, kind: 'fulltext', text: JSON.stringify(last.value.value) }, evidenceIds: ids, corpus });
      }
      nodes = next;
    }
    if (!last?.value) return failed(createProviderError({ provider: 'notes', message: '全文没有可用于总结的片段' }), attempts);
    const sum = (field: 'inputTokens' | 'outputTokens') => usages.some(usage => usage[field] === null) ? null : usages.reduce((value, usage) => value + (usage[field] ?? 0), 0);
    return { ...last, value: { ...last.value, usage: { inputTokens: sum('inputTokens'), outputTokens: sum('outputTokens'), estimatedCost: null, currency: null } }, attempts };
  } catch {
    if (ctx.signal.aborted) return cancelled(attempts);
    return failed(createProviderError({ provider: 'notes', message: '分段总结或合并未完成；请检查上下文/输入上限或服务状态，未保存部分结果' }), attempts);
  }
}
