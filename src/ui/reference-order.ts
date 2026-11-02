import type {StoredCitationGraph} from '../contracts/storage.js';
export interface ReferenceOrderDraft{slots:Array<string|null>;unplaced:string[]}
export function referenceDoi(value:unknown):string|null{
 if(typeof value!=='string')return null;
 const doi=value.trim().replace(/^https?:\/\/(?:dx\.)?doi\.org\//i,'').replace(/^doi:\s*/i,'').toLowerCase();return /^10\.\d{4,9}\/\S+$/.test(doi)?doi:null;
}
export function knownReferenceDois(graph:StoredCitationGraph):Set<string>{return new Set([...(graph.referenceDoiList??[]),...(graph.unpositionedDois??[]),...graph.edges.map(edge=>edge.citedWork.doi)].map(referenceDoi).filter((doi):doi is string=>!!doi))}
export function referenceOrderDraft(graph:StoredCitationGraph):ReferenceOrderDraft{
 const slots=(graph.referenceDoiList??[]).map(referenceDoi),known=knownReferenceDois(graph);
 const count=graph.counts.find(value=>value.count!==null&&value.count>=0)?.count;
 const size=Math.max(slots.length,count??known.size);if(size>1000000)throw Error('参考文献编号数量过大');
 while(slots.length<size)slots.push(null);
 const placed=new Set(slots.filter((doi):doi is string=>!!doi)),remaining=[...known].filter(doi=>!placed.has(doi));
 let cursor=0;for(let i=0;i<slots.length&&cursor<remaining.length;i++)if(!slots[i])slots[i]=remaining[cursor++]!;
 return {slots,unplaced:remaining.slice(cursor)};
}
export function moveReference(draft:ReferenceOrderDraft,from:number,to:number):void{
 if(!Number.isInteger(to)||to<0||to>=draft.slots.length||from<0||from>=draft.slots.length)throw Error('请输入有效参考文献编号');
 const [value]=draft.slots.splice(from,1);draft.slots.splice(to,0,value??null);
}
export function placeReference(draft:ReferenceOrderDraft,pool:number,position:number):void{
 if(!Number.isInteger(position)||position<0||position>=draft.slots.length||pool<0||pool>=draft.unplaced.length)throw Error('请输入有效参考文献编号');
 const [doi]=draft.unplaced.splice(pool,1),old=draft.slots[position];draft.slots[position]=doi!;if(old)draft.unplaced.push(old);
}
export function clearReferenceSlot(draft:ReferenceOrderDraft,index:number):void{const old=draft.slots[index];if(old){draft.unplaced.push(old);draft.slots[index]=null}else draft.slots.splice(index,1)}
export function validateReferenceOrder(graph:StoredCitationGraph,draft:ReferenceOrderDraft):void{
 if(!draft.slots.length||draft.slots.length>1000000)throw Error('请保留至少一个参考文献编号');
 const existing=knownReferenceDois(graph),all=[...draft.slots,...draft.unplaced];
 if(all.some(doi=>doi!==null&&(referenceDoi(doi)!==doi||!existing.has(doi))))throw Error('排序只允许调整已有 DOI，不能添加新的 DOI');
 const submitted=new Set(all.filter((doi):doi is string=>!!doi));if([...existing].some(doi=>!submitted.has(doi)))throw Error('排序不能丢失已有 DOI');
 if(!draft.slots.some(Boolean)&&draft.unplaced.length)throw Error('请至少为一个 DOI 指定编号，未编号 DOI 会保留');
}
