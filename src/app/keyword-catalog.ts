import type { KeywordIndex } from '../contracts/keywords.js';
import type { KeywordStore } from '../contracts/storage.js';
import type { ItemRef } from '../contracts/identity.js';
import type { JobContext } from '../contracts/jobs.js';
import type { KeywordCatalog, KeywordProgress } from '../ui/keyword-catalog.js';
import { termKey, type TermLibrary } from '../ui/terms.js';

const GROUPS = ['topics','methods','tasks','objects','datasets','metrics','conclusions'] as const;
interface KeywordSource { listRecords(kind?: 'keyword_index'): Promise<Array<{key: string; payload: unknown}>> }
export function createKeywordCatalog(options: {
  backend: KeywordSource; store: KeywordStore; library: TermLibrary;
  onChanged?: (items: ItemRef[]) => void;
}): KeywordCatalog {
  const records = async () => (await options.backend.listRecords('keyword_index')).flatMap(row => {
    const match = /^(\d+)\/([^/]+)$/.exec(row.key);
    if (!match || !row.payload || typeof row.payload !== 'object') return [];
    const index = row.payload as KeywordIndex;
    if (!GROUPS.every(group => Array.isArray(index[group]))) return [];
    return [{item:{libraryId:Number(match[1]),itemKey:match[2]!}, index}];
  });
  let queue: Promise<unknown> = Promise.resolve();
  const mutate = (fn:()=>Promise<number>) => { const next=queue.then(fn); queue=next.catch(()=>undefined); return next; };
  async function rewrite(keys: Set<string>, target: string | null, ctx: JobContext, onProgress?: KeywordProgress): Promise<number> {
    const changed: ItemRef[] = [];
    try {
      // 直接用 listRecords 拿到的快照判断，不再逐篇 readItemIndex：
      // 原来每删一个关键词都要为全库每个条目多读一次存储记录，这是删除很慢的主因。
      for (const row of await records()) {
        if (ctx.signal.aborted) throw new Error(`已停止，已更新 ${changed.length} 篇`);
        const index = row.index;
        if (!GROUPS.some(g=>index[g].some(t=>keys.has(termKey(t.term))))) continue;
        const next={...index,builtAt:ctx.now()}; const seen=new Set<string>();
        for (const group of GROUPS) next[group]=index[group].flatMap(entry=>{
          const matched=keys.has(termKey(entry.term)); if(matched&&target===null)return [];
          const term=matched?target!:entry.term,key=termKey(term);if(seen.has(key))return [];seen.add(key);
          return [{...entry,term,normalized:key}];
        });
        const saved=await options.store.writeItemIndex(row.item,next,ctx);
        if(!saved.value||!['written','skipped'].includes(saved.value.status))throw new Error(saved.error?.message??'关键词保存失败');
        changed.push(row.item);
        onProgress?.(changed.length);
      }
      return changed.length;
    } finally { if(changed.length)options.onChanged?.(changed); }
  }
  return {
    async list(ctx) {
      await queue;
      const vocabulary=await options.library.list(ctx); const aliases=new Map<string,string>();
      const values=new Map<string,{term:string;aliases:string[];documents:number}>();
      for(const entry of vocabulary){const key=termKey(entry.term);values.set(key,{...entry,documents:0});for(const alias of entry.aliases)aliases.set(termKey(alias),key);}
      for(const row of await records()){
        const seen=new Set<string>();
        for(const group of GROUPS)for(const entry of row.index[group]){
          const raw=termKey(entry.term),key=aliases.get(raw)??raw;if(!key||seen.has(key))continue;seen.add(key);
          const value=values.get(key)??{term:entry.term,aliases:[],documents:0};value.documents++;values.set(key,value);
        }
      }
      return [...values.values()].sort((a,b)=>b.documents-a.documents||a.term.localeCompare(b.term));
    },
    remove(term,ctx,onProgress) {return mutate(async()=>{
      const entry=(await options.library.list(ctx)).find(v=>termKey(v.term)===termKey(term));
      const keys=new Set([term,...(entry?.aliases??[])].map(termKey));
      const count=await rewrite(keys,null,ctx,onProgress);
      await options.library.remove(term,ctx);
      options.library.savePending(options.library.pending().filter(v=>!keys.has(termKey(v))));
      return count;
    });},
    merge(from,target,ctx,onProgress) {return mutate(async()=>{
      if(!termKey(from)||!termKey(target))throw new Error('请选择来源和目标关键词');
      const entries=await options.library.list(ctx);
      const source=entries.find(v=>termKey(v.term)===termKey(from));
      const destination=entries.find(v=>termKey(v.term)===termKey(target)||v.aliases.some(a=>termKey(a)===termKey(target)));
      const canonical=destination?.term??target.trim();
      const keys=new Set([from,...(source?.aliases??[])].map(termKey));
      const count=await rewrite(keys,canonical,ctx,onProgress);
      await options.library.merge(from,canonical,ctx);
      options.library.savePending(options.library.pending().map(v=>keys.has(termKey(v))?canonical:v));
      return count;
    });},
  };
}
