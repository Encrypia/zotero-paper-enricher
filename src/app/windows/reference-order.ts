import type {ReferenceOrderEditor} from '../adapters/manual-reference-order.js';
import {moveReference,placeReference,clearReferenceSlot} from '../../ui/reference-order.js';
import {currentWindow,currentDocument} from '../../ui/dom/dom-types.js';
const win=currentWindow(),doc=currentDocument();
win?.addEventListener('DOMContentLoaded',()=>{
 const args=win.arguments?.[0] as ReferenceOrderEditor|undefined;if(!args||!doc){win.close();return;}
 const draft={slots:[...args.draft.slots],unplaced:[...args.draft.unplaced]},rows=doc.getElementById('rows')!,status=doc.getElementById('status')!,confirm=doc.getElementById('confirm')!,cancel=doc.getElementById('cancel')!;
 doc.getElementById('title')!.textContent=args.title;let page=0,busy=false;const pageSize=100;
 const message=(error:unknown)=>{status.textContent=String((error as Error)?.message??error)};
 const button=(label:string,action:()=>void)=>{const node=doc.createElement('button');node.textContent=label;node.addEventListener('click',event=>{event.preventDefault();try{action();status.textContent='';render()}catch(error){message(error)}});return node};
 const render=()=>{
  const total=draft.slots.length+draft.unplaced.length;page=Math.max(0,Math.min(page,Math.ceil(total/pageSize)-1));rows.replaceChildren();
  for(let index=page*pageSize;index<Math.min(total,(page+1)*pageSize);index++){
   const placed=index<draft.slots.length,pool=index-draft.slots.length,doi=placed?draft.slots[index]:draft.unplaced[pool];
   const tr=doc.createElement('tr');tr.setAttribute('data-row-parity',index%2?'odd':'even');
   const number=doc.createElement('td'),input=doc.createElement('input');input.setAttribute('type','number');input.setAttribute('min','1');input.setAttribute('max',String(draft.slots.length));input.setAttribute('aria-label',placed?'参考文献编号':'放入编号');input.value=placed?String(index+1):'';input.disabled=busy;
   input.addEventListener('change',()=>{try{const target=Number(input.value)-1;if(placed)moveReference(draft,index,target);else placeReference(draft,pool,target);page=Math.floor(target/pageSize);status.textContent='';render()}catch(error){message(error);render()}});number.append(input);
   const value=doc.createElement('td');if(doi){const link=doc.createElement('a');link.textContent=doi;link.setAttribute('href','https://doi.org/'+doi);link.addEventListener('click',event=>{event.preventDefault();args.openDoi(doi)});value.append(link)}else value.textContent='—';
   const actions=doc.createElement('td');if(placed){const up=button('↑',()=>{moveReference(draft,index,index-1);page=Math.floor((index-1)/pageSize)}),down=button('↓',()=>{moveReference(draft,index,index+1);page=Math.floor((index+1)/pageSize)}),clear=button(doi?'留空':'删除',()=>clearReferenceSlot(draft,index));up.disabled=busy||index===0;down.disabled=busy||index===draft.slots.length-1;clear.disabled=busy;actions.append(up,down,clear)}else actions.textContent='未编号';
   tr.append(number,value,actions);rows.append(tr);
  }
  doc.getElementById('page')!.textContent=total?`${page*pageSize+1}–${Math.min(total,(page+1)*pageSize)} / ${total}`:'';
  doc.getElementById('prev')!.disabled=busy||page===0;doc.getElementById('next')!.disabled=busy||(page+1)*pageSize>=total;
  doc.getElementById('add-empty')!.disabled=busy;confirm.disabled=busy;
 };
 doc.getElementById('prev')!.addEventListener('click',()=>{page--;render()});doc.getElementById('next')!.addEventListener('click',()=>{page++;render()});
 doc.getElementById('add-empty')!.addEventListener('click',()=>{draft.slots.push(null);page=Math.floor((draft.slots.length-1)/pageSize);render()});
 doc.getElementById('open-pdf')!.addEventListener('click',()=>{void args.openPdf().catch(message)});
 confirm.addEventListener('click',()=>{if(busy)return;busy=true;status.textContent='正在保存…';render();void args.save(draft).then(result=>{if(!result.ok)status.textContent=result.message}).catch(message).finally(()=>{busy=false;render()})});
 cancel.addEventListener('click',()=>args.cancel());win.addEventListener('unload',()=>args.cancel());render();
});
