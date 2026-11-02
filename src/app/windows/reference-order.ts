import type {ReferenceOrderEditor} from '../adapters/manual-reference-order.js';
import {moveReference,placeReference,clearReferenceSlot} from '../../ui/reference-order.js';
import {currentWindow,currentDocument} from '../../ui/dom/dom-types.js';
import type {ReferenceMetadata} from '../adapters/reference-metadata.js';
const win=currentWindow(),doc=currentDocument();
win?.addEventListener('DOMContentLoaded',()=>{
 const args=win.arguments?.[0] as ReferenceOrderEditor|undefined;if(!args||!doc){win.close();return;}
 const draft={slots:[...args.draft.slots],unplaced:[...args.draft.unplaced]},rows=doc.getElementById('rows')!,status=doc.getElementById('status')!,confirm=doc.getElementById('confirm')!,cancel=doc.getElementById('cancel')!;
 doc.getElementById('title')!.textContent=args.title;let page=0,busy=false;const pageSize=100;
 let closed=false,activeLookups=0;
 const pendingLookups:Array<{doi:string;resolve:(value:ReferenceMetadata|null)=>void}>=[];
 const metadata=new Map<string,Promise<ReferenceMetadata|null>>();
 const pump=()=>{while(!closed&&activeLookups<2&&pendingLookups.length){const task=pendingLookups.shift()!;activeLookups++;void args.loadMetadata!(task.doi).then(task.resolve,()=>task.resolve(null)).finally(()=>{activeLookups--;pump()})}};
 const lookup=(doi:string)=>{let promise=metadata.get(doi);if(!promise){promise=new Promise<ReferenceMetadata|null>(resolve=>{pendingLookups.push({doi,resolve})});metadata.set(doi,promise);pump()}return promise};
 const message=(error:unknown)=>{status.textContent=String((error as Error)?.message??error)};
 const button=(label:string,action:()=>void)=>{const node=doc.createElement('button');node.textContent=label;node.addEventListener('click',event=>{event.preventDefault();try{action();status.textContent='';render()}catch(error){message(error)}});return node};
 const render=()=>{
  const total=draft.slots.length+draft.unplaced.length;page=Math.max(0,Math.min(page,Math.ceil(total/pageSize)-1));rows.replaceChildren();
  for(let index=page*pageSize;index<Math.min(total,(page+1)*pageSize);index++){
   const placed=index<draft.slots.length,pool=index-draft.slots.length,doi=placed?draft.slots[index]:draft.unplaced[pool];
   const tr=doc.createElement('tr');tr.setAttribute('data-row-parity',index%2?'odd':'even');
   const number=doc.createElement('td'),input=doc.createElement('input');input.setAttribute('type','number');input.setAttribute('min','1');input.setAttribute('max',String(draft.slots.length));input.setAttribute('aria-label',placed?'参考文献编号':'放入编号');if(!placed)input.setAttribute('placeholder','编号');input.value=placed?String(index+1):'';input.disabled=busy;
   input.addEventListener('change',()=>{try{const target=Number(input.value)-1;if(placed)moveReference(draft,index,target);else placeReference(draft,pool,target);page=Math.floor(target/pageSize);status.textContent='';render()}catch(error){message(error);render()}});number.append(input);
   const value=doc.createElement('td');if(doi){const link=doc.createElement('a');link.textContent=doi;link.setAttribute('href','https://doi.org/'+doi);link.addEventListener('click',event=>{event.preventDefault();args.openDoi(doi)});value.append(link)}else value.textContent='—';
   const title=doc.createElement('td'),year=doc.createElement('td'),journal=doc.createElement('td');title.className='reference-title';title.textContent=doi&&args.loadMetadata?'查询中…':'—';year.textContent='—';journal.textContent='—';
   if(doi&&args.loadMetadata)void lookup(doi).then(data=>{if(closed)return;title.textContent=data?.title??'未找到标题';title.title=data?.title??'';year.textContent=data?.year!==null&&data?.year!==undefined?String(data.year):'—';journal.textContent=data?.journal??'—';journal.title=data?.journal??''});
   const actions=doc.createElement('td');if(placed){const up=button('↑',()=>{moveReference(draft,index,index-1);page=Math.floor((index-1)/pageSize)}),down=button('↓',()=>{moveReference(draft,index,index+1);page=Math.floor((index+1)/pageSize)}),clear=button(doi?'留空':'删除',()=>clearReferenceSlot(draft,index));up.disabled=busy||index===0;down.disabled=busy||index===draft.slots.length-1;clear.disabled=busy;actions.append(up,down,clear)}else actions.textContent='未编号';
   tr.append(number,title,year,journal,value,actions);rows.append(tr);
  }
  doc.getElementById('page')!.textContent=total?`${page*pageSize+1}–${Math.min(total,(page+1)*pageSize)} / ${total}`:'';
  doc.getElementById('prev')!.disabled=busy||page===0;doc.getElementById('next')!.disabled=busy||(page+1)*pageSize>=total;
  doc.getElementById('add-empty')!.disabled=busy;confirm.disabled=busy;
 };
 doc.getElementById('prev')!.addEventListener('click',()=>{page--;render()});doc.getElementById('next')!.addEventListener('click',()=>{page++;render()});
 doc.getElementById('add-empty')!.addEventListener('click',()=>{draft.slots.push(null);page=Math.floor((draft.slots.length-1)/pageSize);render()});
 doc.getElementById('open-pdf')!.addEventListener('click',()=>{void args.openPdf().catch(message)});
 confirm.addEventListener('click',()=>{if(busy)return;busy=true;status.textContent='正在保存…';render();void args.save(draft).then(result=>{if(!result.ok)status.textContent=result.message}).catch(message).finally(()=>{busy=false;render()})});
 cancel.addEventListener('click',()=>args.cancel());win.addEventListener('unload',()=>{closed=true;for(const task of pendingLookups.splice(0))task.resolve(null);args.cancel()});render();
});
