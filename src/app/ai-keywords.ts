import type { PaperMaterial } from '../contracts/material.js';
import type { JobContext } from '../contracts/jobs.js';
import type { AiService } from '../contracts/services.js';
import { createKeywordIndex, type KeywordTerm, type KeywordIndexResult } from '../contracts/keywords.js';
import { createProvenance } from '../contracts/provenance.js';
import { notFound, succeeded } from '../contracts/results.js';
import { buildKeywordAiRequest, parseKeywordAiValue, KEYWORDS_SCHEMA_VERSION } from '../modules/keywords/index.js';
import { MAX_AI_TAGS, termKey } from '../ui/terms.js';

/** 由“开始总结”的本次授权触发；不将用户标签或作者关键词混入 AI 标签。 */
export async function generateAiKeywordIndex(material: PaperMaterial, ai: AiService, ctx: JobContext): Promise<KeywordIndexResult> {
  const request = buildKeywordAiRequest(material, null);
  if (!request) return notFound([], '没有可用的摘要或全文材料，无法生成 AI 标签');
  const preview = await ai.previewMaterials(request, ctx);
  if (ctx.signal.aborted) return notFound([], '已停止 AI 标签生成');
  const result = await ai.generateStructured<unknown>({ ...request, confirmation: { previewId: preview.previewId, confirmedAt: ctx.now() } }, ctx);
  if (!result.value || !['success', 'partial'].includes(result.status)) return { ...result, value: null };
  const parsed = parseKeywordAiValue(result.value.value, request.materials.map(material => material.materialId));
  const index = createKeywordIndex({ schemaVersion: KEYWORDS_SCHEMA_VERSION, materialHash: material.materialHash, builtAt: ctx.now(), provenance: result.provenance ?? createProvenance({ provider: 'ai-keywords', fetchedAt: ctx.now() }) });
  const seen = new Set<string>();
  for (const entry of parsed) {
    // 标签是短术语，不接收整句摘要或阅读价值段落。
    if (entry.term.length > 48 || /[。！？\n]/u.test(entry.term) || !entry.evidenceRefs.length) continue;
    const key = termKey(entry.term); if (seen.has(key) || seen.size >= MAX_AI_TAGS) continue; seen.add(key);
    const term: KeywordTerm = { term: entry.term, normalized: key, language: null, source: 'model', evidenceRefs: entry.evidenceRefs };
    index[entry.category].push(term);
  }
  if (!parsed.length || !Object.values(index).some(value => Array.isArray(value) && value.length)) return notFound([], '模型未返回有效 AI 标签');
  return succeeded(index, index.provenance);
}
