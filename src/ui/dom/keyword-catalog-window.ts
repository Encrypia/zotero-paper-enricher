import type { KeywordCatalog, KeywordFrequency } from '../keyword-catalog.js';
import { similarTerms, termKey } from '../terms.js';
import { createNullLogger } from '../../contracts/logging.js';
import { createElement } from './shared.js';
import { NO_SORT, applySort, attachSortableHeaders, type SortState } from './table-sort.js';
import { requireElement, type DomDocument } from './dom-types.js';

/**
 * 关键词列表窗口。
 *
 * 删除 / 合并会逐篇改写条目里的关键词，词条多时耗时以秒计。这里**不设全局 busy 锁**：
 * 每个词条各自记录是否在处理中，只有那一行按钮禁用，其它行、搜索、重载继续可用；
 * 多个操作可以同时排进队列（词表与目录本身串行，写入仍然安全）。
 */
export function mountKeywordCatalogWindow(options:{doc:DomDocument;catalog:KeywordCatalog}):()=>void {
  const {doc,catalog}=options;
  const rows=requireElement(doc,'keyword-rows'),search=requireElement(doc,'keyword-search'),status=requireElement(doc,'keyword-status');
  const mergeBox=requireElement(doc,'keyword-merge-box'),target=requireElement(doc,'keyword-merge-target');
  let entries:KeywordFrequency[]=[],disposed=false,from:string|null=null,reloading=false;
  /** 表头排序：正序 → 倒序 → 取消；默认按目录顺序（文献数降序）。 */
  let sort: SortState = NO_SORT;
  const sortColumns = [
    { key: 'term', label: '关键词' },
    { key: 'documents', label: '文献数' },
    { key: 'aliases', label: '别名' },
  ] as const;
  const sortValue = (entry: KeywordFrequency, key: string): string | number | null =>
    key === 'documents' ? entry.documents
      : key === 'aliases' ? (entry.aliases.length ? entry.aliases.join('、') : null)
        : entry.term;
  /** 处理中的词条（按 termKey）：同一词条不重复提交，其它词条不受影响。 */
  const inFlight=new Set<string>();
  const context=()=>({jobId:'pe-keyword-catalog-user-edit',signal:new AbortController().signal,logger:createNullLogger(),now:()=>new Date().toISOString(),reportProgress(){}});
  const render=()=>{
    if(disposed)return;
    rows.replaceChildren();
    const query=termKey(search.value);
    const visible=applySort(
      entries.filter(e=>termKey(e.term).includes(query)||e.aliases.some(a=>termKey(a).includes(query))),
      sort,
      sortValue,
    );
    for(const entry of visible){
      const key=termKey(entry.term);
      const row=createElement(doc,'tr');
      row.setAttribute('data-term',entry.term);
      if(inFlight.has(key))row.setAttribute('aria-busy','true');
      const cell=createElement(doc,'td',{text:entry.term});cell.title=entry.term;
      const aliases=createElement(doc,'td',{text:entry.aliases.join('、')});aliases.title=entry.aliases.join('、');
      const actions=createElement(doc,'td');
      const remove=createElement(doc,'button',{text:'删除'});remove.disabled=inFlight.has(key);
      remove.addEventListener('click',()=>{
        void run(entry.term,(onProgress)=>catalog.remove(entry.term,context(),onProgress));
      });
      const merge=createElement(doc,'button',{text:'合并…'});merge.disabled=inFlight.has(key)||entries.length<2;
      merge.addEventListener('click',()=>{
        from=entry.term;
        const others=entries.map(e=>e.term).filter(t=>termKey(t)!==termKey(from!));
        const similar=similarTerms(entry.term,others),ordered=[...similar,...others.filter(t=>!similar.includes(t))];
        target.replaceChildren();
        for(const value of ordered){
          const option=createElement(doc,'option',{text:(similar.includes(value)?'相似：':'')+value});
          option.setAttribute('value',value);
          target.append(option);
        }
        target.value=ordered[0]??'';
        mergeBox.hidden=false;
        requireElement(doc,'keyword-merge-label').textContent=`将“${entry.term}”合并到`;
      });
      actions.append(remove,merge);
      row.append(cell,createElement(doc,'td',{text:String(entry.documents)}),aliases,actions);
      rows.append(row);
    }
    if(!visible.length){
      const tr=createElement(doc,'tr'),td=createElement(doc,'td',{text:'没有关键词'});
      td.setAttribute('colspan','4');
      tr.append(td);
      rows.append(tr);
    }
    requireElement(doc,'keyword-count').textContent=`${visible.length}/${entries.length}`;
  };
  async function load(){ entries=await catalog.list(context()); render(); }
  /** 处理一个词条：只锁这一行；全部结束再统一刷新列表。 */
  async function run(term:string,action:(onProgress:(updated:number)=>void)=>Promise<number>){
    const key=termKey(term);
    if(inFlight.has(key))return;
    inFlight.add(key);
    // 只重画（不读存储）：被点的那一行立刻显示忙碌、按钮禁用，其它行照常可用。
    render();
    status.textContent=`正在处理「${term}」…`;
    try{
      const count=await action((updated)=>{status.textContent=`正在处理「${term}」…已更新 ${updated} 篇`;});
      status.textContent=`已保存「${term}」，更新 ${count} 篇文献`;
      mergeBox.hidden=true;
    }catch(error){
      status.textContent=`未完成：${error instanceof Error?error.message:String(error)}`;
    }finally{
      inFlight.delete(key);
      // 还有别的词条在处理时不抢着重载，免得把它们的进度刷掉。
      if(inFlight.size===0)await reload(); else render();
    }
  }
  async function reload(){
    if(reloading)return;
    reloading=true;
    try{await load();}
    catch(error){status.textContent=`读取失败：${String(error)}`;render();}
    finally{reloading=false;}
  }
  search.addEventListener('input',render);
  const headerRow=doc.getElementById('keyword-head');
  if(headerRow){
    attachSortableHeaders({
      doc,
      headerRow,
      columns: sortColumns,
      onChange:(state)=>{sort=state;render();},
    });
  }
  requireElement(doc,'keyword-reload').addEventListener('click',()=>{void reload();});
  requireElement(doc,'keyword-merge-confirm').addEventListener('click',()=>{
    if(!from||!target.value)return;
    const source=from;
    void run(source,(onProgress)=>catalog.merge(source,target.value,context(),onProgress));
  });
  requireElement(doc,'keyword-merge-cancel').addEventListener('click',()=>{mergeBox.hidden=true;});
  void reload();
  return()=>{disposed=true;};
}
