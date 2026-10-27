import type { AgentClientIdentity, AgentContentReader } from '../contracts/agent.js';
import { checkPermission } from '../contracts/agent.js';
import type { ItemRef } from '../contracts/identity.js';
import type { JobContext } from '../contracts/jobs.js';
import type { LocatedText, TextFragment } from '../contracts/fulltext.js';
import type { StoredAbstract } from '../contracts/storage.js';
import type { ProviderResult } from '../contracts/results.js';
import { cancelled, notFound, partial, succeeded } from '../contracts/results.js';
import type { AgentLibraryPort } from './types.js';
import { filterBibliographicEntries } from './selection.js';
import { assertAgentAllowed, invalidRequest, notReady } from './errors.js';

export interface TextChunkQuery {
  maxPages: number;
  startFragment: number;
  maxFragments: number;
  maxCharacters: number;
}

export interface AbstractView extends StoredAbstract {
  item: ItemRef;
  totalCharacters: number;
  truncated: boolean;
}

export interface TextChunkView extends LocatedText {
  item: ItemRef;
  returnedCharacters: number;
  startFragment: number;
  nextFragment: number | null;
  truncated: boolean;
  sourcePartial: boolean;
  maxPages: number;
}

export function materialInteger(value: unknown, label: string, fallback: number, min: number, max: number): number {
  if (value === undefined) return fallback;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw invalidRequest(`${label} 必须是 ${min}-${max} 范围内的整数`);
  }
  return value;
}

/** 只读适配：权限与条目过滤先于材料访问；审计只记录标识、范围和数量。 */
export function createMaterialReader(options: {
  content?: AgentContentReader;
  library?: AgentLibraryPort;
  audit(client: AgentClientIdentity, item: ItemRef, details: Record<string, unknown>): Promise<void>;
}) {
  async function eligible(client: AgentClientIdentity, item: ItemRef, ctx: JobContext): Promise<boolean> {
    assertAgentAllowed(checkPermission(client, 'read'));
    if (!options.library) throw notReady('未接线文库只读通道');
    const result = await options.library.get([item], ctx);
    if (result.status !== 'success' && result.status !== 'partial') {
      if (result.status === 'not_found') return false;
      throw notReady('无法核对文献条目，请稍后重试');
    }
    return filterBibliographicEntries(result.value ?? [], item.libraryId).items.some(
      (ref) => ref.libraryId === item.libraryId && ref.itemKey === item.itemKey,
    );
  }
  return {
    async getAbstract(client: AgentClientIdentity, item: ItemRef, maxCharacters: number, ctx: JobContext): Promise<ProviderResult<AbstractView>> {
      assertAgentAllowed(checkPermission(client, 'read'));
      materialInteger(maxCharacters, 'maxCharacters', 20000, 1, 50000);
      if (ctx.signal.aborted) return cancelled();
      if (!options.content?.readAbstract) throw notReady('未接线摘要读取通道');
      if (!await eligible(client, item, ctx)) return notFound([], '条目不存在或不是可读取的文献');
      const result = await options.content.readAbstract(item, ctx);
      if (ctx.signal.aborted) return cancelled();
      if (!result.value || !result.provenance) return { ...result, value: null };
      const totalCharacters = result.value.text?.length ?? 0;
      const truncated = totalCharacters > maxCharacters;
      const value: AbstractView = { ...result.value, item, text: result.value.text?.slice(0, maxCharacters) ?? null, totalCharacters, truncated };
      await options.audit(client, item, { tool: 'get_abstract', returnedCharacters: value.text?.length ?? 0, totalCharacters, truncated });
      if (truncated || result.status === 'partial') return partial(value, result.provenance, [result.note, truncated ? `摘要已截断为 ${maxCharacters} 字符（原 ${totalCharacters} 字符）` : null].filter(Boolean).join('；'), result.attempts);
      return succeeded(value, result.provenance, result.attempts);
    },
    async getTextChunks(client: AgentClientIdentity, item: ItemRef, query: TextChunkQuery, ctx: JobContext): Promise<ProviderResult<TextChunkView>> {
      assertAgentAllowed(checkPermission(client, 'read'));
      materialInteger(query.maxPages, 'maxPages', 5, 1, 20);
      materialInteger(query.startFragment, 'startFragment', 0, 0, 1000000);
      materialInteger(query.maxFragments, 'maxFragments', 10, 1, 40);
      materialInteger(query.maxCharacters, 'maxCharacters', 12000, 1, 20000);
      if (ctx.signal.aborted) return cancelled();
      if (!options.content?.readText) throw notReady('未接线本地 PDF 定位文本读取通道');
      if (!await eligible(client, item, ctx)) return notFound([], '条目不存在或不是可读取的文献');
      const result = await options.content.readText(item, query.maxPages, ctx);
      if (ctx.signal.aborted) return cancelled();
      if (!result.value || !result.provenance) return { ...result, value: null };
      const source = result.value;
      const fragments: TextFragment[] = [];
      let returnedCharacters = 0;
      let index = query.startFragment;
      // 不截断片段，确保定位与文本一致，nextFragment 可以无遗漏地继续读取。
      while (index < source.fragments.length && fragments.length < query.maxFragments) {
        const fragment = source.fragments[index]!;
        if (returnedCharacters + fragment.text.length > query.maxCharacters) break;
        fragments.push(fragment);
        returnedCharacters += fragment.text.length;
        index += 1;
      }
      if (!fragments.length && index < source.fragments.length) throw invalidRequest('maxCharacters 小于下一完整片段，请增大字符上限');
      const nextFragment = index < source.fragments.length ? index : null;
      const sourcePartial = result.status === 'partial' || source.pageCount === null || source.pageCount > query.maxPages;
      const truncated = nextFragment !== null || query.startFragment > 0 || sourcePartial;
      const value: TextChunkView = { ...source, fragments, item, returnedCharacters, startFragment: query.startFragment, nextFragment, truncated, sourcePartial, maxPages: query.maxPages };
      await options.audit(client, item, { tool: 'get_text_chunks', maxPages: query.maxPages, startFragment: query.startFragment, fragments: fragments.length, returnedCharacters, sourcePartial });
      if (truncated) return partial(value, result.provenance, [result.note, `本次最多读取前 ${query.maxPages} 页；返回 ${fragments.length} 个片段、${returnedCharacters} 字符`, nextFragment !== null ? `后续片段从 ${nextFragment} 开始` : null, sourcePartial ? '来源或页数覆盖不完整' : null].filter(Boolean).join('；'), result.attempts);
      return succeeded(value, result.provenance, result.attempts);
    },
  };
}
