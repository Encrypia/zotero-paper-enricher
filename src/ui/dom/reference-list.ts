import type {ReferenceOrderEditor} from '../../app/adapters/manual-reference-order.js';
import type {ReferenceMetadata,ReferenceMetadataField} from '../../app/adapters/reference-metadata.js';
import {moveReference,placeReference,clearReferenceSlot} from '../reference-order.js';
import type {DomDocument,DomWindow,DomElement} from './dom-types.js';
import {setProgress} from './shared.js';
import {requireElement} from './dom-types.js';

export function mountReferenceList(doc:DomDocument,_win:DomWindow,args:ReferenceOrderEditor):()=>void{
 const node=(id:string)=>requireElement(doc,id),draft={slots:[...args.draft.slots],unplaced:[...args.draft.unplaced]};
 const references=args.direction!=='citations',rows=node('rows'),status=node('status'),pageSize=100;
 let page=0,busy=false,closed=false,sorting=args.sorting===true,confirmed=args.confirmed===true,operation:AbortController|null=null;
 const selected=new Set<string>(),data=new Map<string,ReferenceMetadata|null>(),localReads=new Map<string,Promise<ReferenceMetadata|null>>();
 const readQueue:Array<{doi:string;resolve:(value:ReferenceMetadata|null)=>void}>=[];let reading=0;
 const message=(error:unknown)=>{status.textContent=String((error as Error)?.message??error)};
 const apply=(cells:{title:DomElement;journal:DomElement;year:DomElement},value:ReferenceMetadata|null)=>{cells.title.textContent=value?.title??'—';cells.title.title=value?.title??'';cells.journal.textContent=value?.journal??'—';cells.journal.title=value?.journal??'';cells.year.textContent=value?.year!==null&&value?.year!==undefined?String(value.year):'—'};
 const pump=()=>{while(!closed&&reading<2&&readQueue.length){const task=readQueue.shift()!;reading++;void args.loadMetadata!(task.doi).then(task.resolve,()=>task.resolve(null)).finally(()=>{reading--;pump()})}};
 const lookup=(doi:string,cells:{title:DomElement;journal:DomElement;year:DomElement})=>{
  if(data.has(doi)){apply(cells,data.get(doi)??null);return}if(!args.loadMetadata)return;
  let read=localReads.get(doi);if(!read){read=new Promise(resolve=>readQueue.push({doi,resolve}));localReads.set(doi,read);pump()}
  void read.then(value=>{if(closed)return;if(!data.has(doi))data.set(doi,value);apply(cells,data.get(doi)??null)});
 };
 const button=(text:string,action:()=>void)=>{const b=doc.createElement('button');b.textContent=text;b.addEventListener('click',event=>{event.preventDefault();if(busy)return;try{action();confirmed=false;status.textContent='';render()}catch(error){message(error)}});return b};
 const allDois=()=>[...new Set([...draft.slots,...draft.unplaced].filter((doi):doi is string=>!!doi))];
 const updateToolbar=()=>{
  const dois=allDois();node('select-all').checked=dois.length>0&&dois.every(doi=>selected.has(doi));node('select-all').disabled=busy||!dois.length;
  node('fill').disabled=busy||!selected.size||!args.fillMetadata;node('stop').disabled=!busy||!operation;
  for(const field of ['title','journal','year'])node('field-'+field).disabled=busy;
  node('confirm').disabled=busy||!draft.slots.length;node('add-empty').disabled=busy;node('mark-confirmed').disabled=busy||!draft.slots.length;node('mark-confirmed').textContent=confirmed?'√ 已确认':'* 未确认';
  node('sort-mode').disabled=busy;node('sort-mode').textContent=sorting?'文献列表':'排序';
 };
 const render=()=>{
  if(closed)return;const indices=Array.from({length:draft.slots.length+draft.unplaced.length},(_,index)=>index).filter(index=>!references||sorting||index>=draft.slots.length||!!draft.slots[index]);const total=indices.length;page=Math.max(0,Math.min(page,Math.ceil(total/pageSize)-1));rows.replaceChildren();
  for(const id of ['open-pdf','add-empty','confirm','mark-confirmed','order-heading'])node(id).hidden=!references||!sorting;
  for(let offset=page*pageSize;offset<Math.min(total,(page+1)*pageSize);offset++){
   const index=indices[offset]!;
   const placed=index<draft.slots.length,pool=index-draft.slots.length,doi=placed?draft.slots[index]:draft.unplaced[pool];
   const tr=doc.createElement('tr');tr.setAttribute('data-row-parity',offset%2?'odd':'even');
   const selection=doc.createElement('td'),check=doc.createElement('input');check.setAttribute('type','checkbox');check.checked=!!doi&&selected.has(doi);check.disabled=busy||!doi;check.setAttribute('aria-label','选择文献');check.addEventListener('change',()=>{if(doi){if(check.checked)selected.add(doi);else selected.delete(doi)}updateToolbar()});selection.append(check);
   const number=doc.createElement('td');
   if(references&&sorting){const input=doc.createElement('input');input.setAttribute('type','number');input.setAttribute('min','1');input.setAttribute('max',String(draft.slots.length));input.setAttribute('aria-label',placed?'参考文献编号':'放入编号');if(!placed)input.setAttribute('placeholder','编号');input.value=placed?String(index+1):'';input.disabled=busy;
    input.addEventListener('change',()=>{if(busy)return;try{const target=Number(input.value)-1;if(placed)moveReference(draft,index,target);else placeReference(draft,pool,target);page=Math.floor(target/pageSize);confirmed=false;status.textContent='';render()}catch(error){message(error);render()}});number.append(input);
   }else number.textContent=references?(placed?String(index+1):'未编号'):String(offset+1);
   const title=doc.createElement('td'),journal=doc.createElement('td'),year=doc.createElement('td');title.className='reference-title';title.textContent='—';journal.textContent='—';year.textContent='—';title.addEventListener('click',()=>{title.classList.toggle('expanded')});if(doi)lookup(doi,{title,journal,year});
   const value=doc.createElement('td');if(doi){const link=doc.createElement('a');link.textContent=doi;link.setAttribute('href','https://doi.org/'+doi);link.addEventListener('click',event=>{event.preventDefault();args.openDoi(doi)});value.append(link)}else value.textContent='—';
   tr.append(selection,number,title,journal,year,value);
   if(references&&sorting){const actions=doc.createElement('td');if(placed){const up=button('↑',()=>{moveReference(draft,index,index-1);page=Math.floor((index-1)/pageSize)}),down=button('↓',()=>{moveReference(draft,index,index+1);page=Math.floor((index+1)/pageSize)}),clear=button(doi?'留空':'删除',()=>clearReferenceSlot(draft,index));up.disabled=busy||index===0;down.disabled=busy||index===draft.slots.length-1;clear.disabled=busy;actions.append(up,down,clear)}else actions.textContent='未编号';tr.append(actions)}rows.append(tr);
  }
  node('page').textContent=total?`${page*pageSize+1}–${Math.min(total,(page+1)*pageSize)} / ${total}`:'';node('prev').disabled=busy||page===0;node('next').disabled=busy||(page+1)*pageSize>=total;updateToolbar();
 };
 (doc as DomDocument&{title:string}).title=(references?'参考文献':'被引文献')+' — '+args.title;
 node('title').textContent=args.title;node('window-kind').textContent=references?'参考文献':'被引文献';for(const id of ['open-pdf','add-empty','confirm','mark-confirmed','order-heading'])node(id).hidden=!references;node('cancel').textContent='关闭';
 node('sort-mode').hidden=!references;node('sort-mode').addEventListener('click',()=>{if(!busy){sorting=!sorting;page=0;render()}});
 for(const field of ['title','journal','year'] as ReferenceMetadataField[]){if(args.fieldSelection)node('field-'+field).checked=args.fieldSelection.includes(field);node('field-'+field).addEventListener('change',()=>args.saveFieldSelection?.((['title','journal','year'] as ReferenceMetadataField[]).filter(value=>node('field-'+value).checked)))}
 node('select-all').addEventListener('change',()=>{if(node('select-all').checked)for(const doi of allDois())selected.add(doi);else selected.clear();render()});
 node('prev').addEventListener('click',()=>{page--;render()});node('next').addEventListener('click',()=>{page++;render()});
 node('add-empty').addEventListener('click',()=>{if(busy)return;draft.slots.push(null);confirmed=false;page=Math.floor((draft.slots.length-1)/pageSize);render()});node('mark-confirmed').addEventListener('click',()=>{if(!busy){confirmed=!confirmed;updateToolbar()}});node('open-pdf').addEventListener('click',()=>{void args.openPdf().catch(message)});
 node('fill').addEventListener('click',()=>{
  if(busy||!args.fillMetadata)return;const fields=(['title','journal','year'] as ReferenceMetadataField[]).filter(field=>node('field-'+field).checked);if(!fields.length){status.textContent='请勾选需要补全的列';return}const targets=allDois().filter(doi=>selected.has(doi));if(!targets.length)return;
  operation=new AbortController();const signal=operation.signal;busy=true;status.textContent='';let completed=0;render();
  const progress=()=>{setProgress(node('progress'),completed,targets.length,null);node('bar').setAttribute('max',String(targets.length));node('bar').setAttribute('value',String(completed))};progress();
  void(async()=>{for(const doi of targets){if(signal.aborted||closed)break;try{const value=await args.fillMetadata!(doi,fields,signal);if(signal.aborted||closed)break;data.set(doi,value)}catch(error){if(signal.aborted)break;message(error)}completed++;progress();render()}})().finally(()=>{args.flushMetadata?.();busy=false;operation=null;if(!closed){if(signal.aborted)status.textContent='已停止';render()}});
 });
 node('stop').addEventListener('click',()=>operation?.abort());node('confirm').addEventListener('click',()=>{if(busy||!references)return;busy=true;status.textContent='正在保存…';render();void args.save(draft,confirmed).then(result=>{if(!result.ok)status.textContent=result.message}).catch(message).finally(()=>{busy=false;if(!closed)render()})});node('cancel').addEventListener('click',()=>args.cancel());render();
 return()=>{closed=true;operation?.abort();for(const task of readQueue.splice(0))task.resolve(null);args.flushMetadata?.();args.cancel()};
}
