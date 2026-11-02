import type { AgentAffiliationView, AgentClientIdentity, AgentContentReader, AgentPage } from '../contracts/agent.js';
import { checkPermission } from '../contracts/agent.js';
import type { ItemRef } from '../contracts/identity.js';
import type { JobContext } from '../contracts/jobs.js';
import { createProviderError } from '../contracts/errors.js';
import { createProvenance } from '../contracts/provenance.js';
import { cancelled, failed, notFound, partial, succeeded, type ProviderResult } from '../contracts/results.js';
import { assertAgentAllowed, invalidRequest, notReady } from './errors.js';
import { filterBibliographicEntries } from './selection.js';
import type { AgentLibraryPort } from './types.js';

/** 只读机构能力；文献身份检查与数据读取分别走现有注入端口。 */
export function createAffiliationReader(options: {
  content?: AgentContentReader;
  library?: AgentLibraryPort;
  maxItems: number;
  audit(client: AgentClientIdentity, requested: number): Promise<void>;
}) {
  return {
    async getAffiliations(client: AgentClientIdentity, refs: ItemRef[], ctx: JobContext): Promise<ProviderResult<AgentPage<AgentAffiliationView>>> {
      assertAgentAllowed(checkPermission(client, 'read'));
      if (!Array.isArray(refs) || refs.length === 0) throw invalidRequest('items 不能为空');
      if (refs.length > options.maxItems) throw invalidRequest(`items 最多 ${options.maxItems} 项`);
      if (ctx.signal.aborted) return cancelled();
      if (!options.library || !options.content?.readAffiliation) throw notReady('未接线作者机构读取通道');
      const library = await options.library.get(refs, ctx);
      if (ctx.signal.aborted) return cancelled();
      if (library.status !== 'success' && library.status !== 'partial') {
        if (library.status === 'not_found') return notFound([], '条目不存在或不是可读取的文献');
        return failed(createProviderError({ provider: 'agent', message: '无法核对文献身份，未读取机构' }));
      }
      const key = (ref: ItemRef) => `${ref.libraryId}/${ref.itemKey}`;
      const eligible = new Set((library.value ?? []).filter(entry => filterBibliographicEntries([entry], entry.item.libraryId).items.length > 0).map(entry => key(entry.item)));
      const selected = refs.filter(ref => eligible.has(key(ref)));
      await options.audit(client, refs.length);
      if (!selected.length) return notFound([], '条目不存在、已删除或不是可读取的文献');
      const rows: AgentAffiliationView[] = [];
      let errors = 0;
      let incomplete = library.status === 'partial';
      for (const ref of selected) {
        if (ctx.signal.aborted) return cancelled();
        try {
          const result = await options.content.readAffiliation(ref, ctx);
          if (ctx.signal.aborted || result.status === 'cancelled') return cancelled();
          if (!['success', 'partial', 'not_found'].includes(result.status)) { errors++; continue; }
          incomplete ||= result.status === 'partial';
          const affiliation = result.value ?? null;
          rows.push({ item: ref, affiliation, hasAffiliation: Boolean(affiliation?.institutions.length || affiliation?.countries.length) });
        } catch { errors++; }
      }
      if (ctx.signal.aborted) return cancelled();
      if (!rows.length && errors) return failed(createProviderError({ provider: 'agent', message: '机构存储读取失败，不能判断是否有机构数据' }));
      const page = { items: rows, nextCursor: null };
      const provenance = createProvenance({ provider: 'agent', fetchedAt: ctx.now(), method: 'read-affiliations' });
      const excluded = refs.length - selected.length;
      if (errors || excluded || incomplete) return partial(page, provenance, [errors ? `${errors} 个条目机构读取失败，已跳过` : null, excluded ? `${excluded} 个不存在、已删除或非文献条目已排除` : null, incomplete ? '来源读取不完整' : null].filter(Boolean).join('；'));
      return succeeded(page, provenance);
    },
  };
}
